import { OpenAPIHono, z } from '@hono/zod-openapi';
import twilio from 'twilio';
import { isUsingEmulator } from '../../../lib/firebase-admin.js';
import { rateLimit, RATE_LIMITS, checkRateLimit } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { loadUserProfile } from '../../outbound/firebase/user-profile-read.js';
import { ensureUserForPhone, linkPhoneToUser } from '../../outbound/firebase/user-identity-write.js';
import { createOtpSession, revokeOtpSession } from '../../outbound/firebase/otp-sessions.js';
import { requireAuth } from '../../../middleware/auth.js';
import { ConflictError } from 'shared/errors';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

export const SendOtpBodySchema = z.object({
    phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number').openapi({
        example: '+15551234567',
        description: 'E.164 format phone number',
    }),
    captchaToken: z.string().max(2048).optional().openapi({
        description: 'Cloudflare Turnstile token',
    }),
});

export const SendOtpDataSchema = z.object({
    status: z.string(),
    phoneNumber: z.string(),
});

export const VerifyOtpBodySchema = z.object({
    phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number').openapi({
        example: '+15551234567',
    }),
    code: z.string().regex(/^\d{6}$/, 'Must be a 6-digit verification code').openapi({
        example: '123456',
    }),
});

export const VerifyOtpDataSchema = z.object({
    sessionToken: z.string(),
    user: z.object({
        id: z.string(),
        phoneNumber: z.string().nullable().optional(),
        displayName: z.string().nullable().optional(),
        handle: z.string().nullable().optional(),
        avatarUrl: z.string().nullable().optional(),
        bio: z.string().nullable().optional(),
        website: z.string().nullable().optional(),
        links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
        stats: z.object({ followers: z.number(), following: z.number(), prompts: z.number() }).optional(),
        unreadReplyCount: z.number(),
        newReplierCount: z.number(),
    }),
});

export const LinkOtpDataSchema = z.object({
    phoneNumber: z.string(),
});

export const authOtpRouter = new OpenAPIHono({
    defaultHook: envelopeValidationHook,
});

function getTwilioVerifyClient() {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const serviceSid = process.env.TWILIO_VERIFY_SERVICE_SID;

    if (!accountSid || !authToken || !serviceSid) {
        return null;
    }
    return {
        client: twilio(accountSid, authToken),
        serviceSid,
    };
}

/**
 * Is the magic-code / no-SMS fallback allowed to run?
 *
 * Both OTP paths below have a branch for "we can't reach Twilio, act like we
 * did" — `/send` returns a `pending` nobody will receive, and the code check
 * accepts `123456`. That branch used to be entered on `!getTwilioVerifyClient()`
 * alone, which reads as "we must be in dev" and is not the same statement: a
 * production service whose `TWILIO_*` env vars were never bound also has no
 * client. That is exactly what happened here — the BFF ran for weeks with no
 * Twilio config at all, so every public prompt page reported an SMS it never
 * sent, and `123456` signed anyone in as any phone number they typed.
 *
 * So the fallback is gated on the environment being a dev one, never on config
 * merely being absent. In production, missing config is an outage to report
 * (503, loud log), not a mode to silently switch into.
 */
function isDevOtpFallbackAllowed(): boolean {
    return isUsingEmulator() || process.env.NODE_ENV !== 'production';
}

/**
 * Check a 6-digit code against Twilio Verify.
 *
 * Extracted so `/verify` (sign in as this number) and `/link` (attach this
 * number to the account I'm already in) cannot drift on what counts as a valid
 * code — the two routes differ in what they do AFTERWARDS, and nowhere else.
 *
 * Returns a boolean rather than throwing: both call sites answer a rejected
 * code with the same 400, and an exception would make the dev/emulator branch
 * read as an error path when it is the normal local flow.
 */
async function isOtpCodeValid(phoneNumber: string, code: string): Promise<boolean> {
    const twilioContext = getTwilioVerifyClient();

    if (!twilioContext || isUsingEmulator()) {
        if (!isDevOtpFallbackAllowed()) {
            // Production with no Twilio Verify config. Reject every code rather
            // than fall through to the magic one — see `isDevOtpFallbackAllowed`.
            logger.error(
                { phoneNumber },
                '[auth-otp] Twilio Verify is not configured; refusing to validate codes in production',
            );
            return false;
        }
        // Dev/emulator: the magic code. `NODE_ENV === 'test'` accepts anything
        // so route tests don't have to know it.
        return code === '123456' || process.env.NODE_ENV === 'test';
    }

    try {
        const check = await twilioContext.client.verify.v2
            .services(twilioContext.serviceSid)
            .verificationChecks.create({ to: phoneNumber, code });
        return check.status === 'approved';
    } catch (err) {
        logger.error({ err, phoneNumber }, '[auth-otp] Verification check failed');
        return false;
    }
}

async function verifyTurnstileToken(token: string | undefined): Promise<boolean> {
    const secret = process.env.TURNSTILE_SECRET_KEY;
    if (!secret) return true; // Skip verification if not configured
    if (!token) return false;

    try {
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ secret, response: token }),
        });
        const data = (await res.json()) as { success: boolean };
        return data.success;
    } catch (err) {
        logger.error({ err }, '[auth-otp] Turnstile verification request failed');
        return false;
    }
}

/**
 * POST /api/v1/auth/otp/send
 * Dispatch SMS verification code via Twilio Verify with Turnstile & rate limit protection.
 */
authOtpRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/send',
        operationId: 'sendPhoneOtp',
        summary: 'Send phone OTP code',
        description: 'Sends a 6-digit SMS verification code to an E.164 phone number via Twilio Verify API.',
        tags: ['auth'],
        middleware: [rateLimit(RATE_LIMITS.auth)],
        request: {
            body: {
                content: {
                    'application/json': {
                        schema: SendOtpBodySchema,
                    },
                },
            },
        },
        responses: {
            200: jsonResponse(SendOtpDataSchema, 'OTP code dispatched successfully'),
            400: errorResponse('Invalid phone number or Turnstile token'),
            429: errorResponse('Too many OTP requests'),
            503: errorResponse('SMS provider is not configured'),
        },
    }),
    async (c) => {
        const body = c.req.valid('json');

        // 1. Verify Turnstile Bot Protection
        const isBotCheckPassed = await verifyTurnstileToken(body.captchaToken);
        if (!isBotCheckPassed) {
            return c.json(errorEnvelope(c, 'Captcha verification failed', { code: 'INVALID_CAPTCHA' }), 400);
        }

        // 2. Per-phone-number rate limit (max 3 dispatches per hour per phone number)
        const phoneRateLimitKey = `ratelimit_phone_otp_${body.phoneNumber.replace(/[^a-zA-Z0-9]/g, '_')}`;
        const phoneRateCheck = await checkRateLimit(phoneRateLimitKey, {
            bucket: 'phone_otp',
            limit: 3,
            windowMs: 60 * 60 * 1000,
        });

        if (!phoneRateCheck.allowed) {
            return c.json(
                errorEnvelope(
                    c,
                    'Too many SMS attempts for this phone number. Please try again in an hour.',
                    { code: 'TOO_MANY_REQUESTS' },
                ),
                429,
            );
        }

        // 3. Twilio Verify API dispatch
        const twilioContext = getTwilioVerifyClient();
        if (!twilioContext || isUsingEmulator()) {
            if (!isDevOtpFallbackAllowed()) {
                // A 200 `pending` here is worse than an error: the client shows
                // "we texted you a code" and the user waits on an SMS that was
                // never dispatched, with nothing in the response to say so.
                logger.error(
                    { phoneNumber: body.phoneNumber },
                    '[auth-otp] Twilio Verify is not configured; cannot dispatch SMS in production',
                );
                return c.json(
                    errorEnvelope(c, 'SMS verification is temporarily unavailable', {
                        code: 'SMS_NOT_CONFIGURED',
                    }),
                    503,
                );
            }
            logger.info(
                { phoneNumber: body.phoneNumber },
                '[auth-otp] Dev/Emulator mode — skipping live Twilio SMS dispatch',
            );
            return c.json(
                {
                    success: true as const,
                    data: {
                        status: 'pending',
                        phoneNumber: body.phoneNumber,
                    },
                },
                200,
            );
        }

        try {
            const verification = await twilioContext.client.verify.v2
                .services(twilioContext.serviceSid)
                .verifications.create({ to: body.phoneNumber, channel: 'sms' });

            return c.json(
                {
                    success: true as const,
                    data: {
                        status: verification.status,
                        phoneNumber: body.phoneNumber,
                    },
                },
                200,
            );
        } catch (err) {
            logger.error({ err, phoneNumber: body.phoneNumber }, '[auth-otp] Failed to send SMS OTP via Twilio');
            return c.json(errorEnvelope(c, 'Failed to send SMS verification code', { code: 'SMS_SEND_FAILED' }), 400);
        }
    },
);

/**
 * POST /api/v1/auth/otp/verify
 * Verify SMS OTP code via Twilio Verify API and return a session token + user profile.
 */
authOtpRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/verify',
        operationId: 'verifyPhoneOtp',
        summary: 'Verify phone OTP code',
        description: 'Verifies the 6-digit code, ensures user profile in Firestore, and returns a session token.',
        tags: ['auth'],
        middleware: [rateLimit(RATE_LIMITS.auth)],
        request: {
            body: {
                content: {
                    'application/json': {
                        schema: VerifyOtpBodySchema,
                    },
                },
            },
        },
        responses: {
            200: jsonResponse(VerifyOtpDataSchema, 'Phone number verified successfully'),
            400: errorResponse('Invalid or expired verification code'),
        },
    }),
    async (c) => {
        const body = c.req.valid('json');

        // 1. Verify 6-digit OTP code
        if (!(await isOtpCodeValid(body.phoneNumber, body.code))) {
            return c.json(errorEnvelope(c, 'Invalid or expired verification code', { code: 'INVALID_OTP' }), 400);
        }

        // 2. Fetch or create the auth record + `users/` doc behind this number.
        // Shared with telephony on purpose: a number that left a voicemail and
        // then signs in here must resolve to the one uid.
        const uid = await ensureUserForPhone(body.phoneNumber);

        // 3. Hydrate user self-profile
        const profile = await loadUserProfile(uid);
        const userSelfProfile = {
            id: uid,
            phoneNumber: body.phoneNumber,
            displayName: profile?.displayName || null,
            handle: profile?.handle || null,
            avatarUrl: profile?.avatarUrl || null,
            bio: profile?.bio || null,
            website: profile?.website || null,
            links: profile?.links || [],
            stats: profile?.stats || { followers: 0, following: 0, prompts: 0 },
            unreadReplyCount: 0,
            newReplierCount: 0,
        };

        // 4. Mint an opaque bearer session.
        //
        // NOT a Firebase custom token (what this returned until now): apps/public
        // ships no Firebase SDK, so it has nothing to exchange one with and sent
        // it back verbatim as a bearer — which only "worked" because
        // `session-verifier` had a fallback that trusted the unsigned JWT
        // payload. See `otp-sessions.ts` for the full story.
        const { token: sessionToken } = await createOtpSession(uid);

        return c.json(
            {
                success: true as const,
                data: {
                    sessionToken,
                    user: userSelfProfile,
                },
            },
            200,
        );
    },
);

/**
 * POST /api/v1/auth/otp/link
 * Verify an SMS code and attach the phone number to the CALLER's account.
 *
 * The sibling of `/verify`, and the distinction is the reason it exists as its
 * own route rather than a flag on that one. `/verify` is a sign-in: it resolves
 * the number to whatever identity owns it, minting one if needed. This is not a
 * sign-in — it requires an existing session and binds the number to *that*
 * account.
 *
 * Both surfaces that call it (apps/web Settings, apps/mobile's LinkPhoneCard)
 * reach it because AT Protocol OAuth is now the only sign-in method on web and
 * mobile, so an account can exist with no number at all — while a number is
 * still what missed-call forwarding keys on and what ties a voicemail to a
 * later reply. This replaces Firebase's `linkWithPhoneNumber`, which needed the
 * client-side Firebase phone-auth SDK and a reCAPTCHA challenge to work.
 */
authOtpRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/link',
        operationId: 'linkPhoneOtp',
        summary: 'Link a verified phone number to the current account',
        description:
            'Verifies the 6-digit code and binds the phone number to the authenticated user. Does NOT sign in — requires an existing session.',
        tags: ['auth'],
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.auth)] as const,
        request: {
            body: {
                content: {
                    'application/json': {
                        schema: VerifyOtpBodySchema,
                    },
                },
            },
        },
        responses: {
            200: jsonResponse(LinkOtpDataSchema, 'Phone number linked to the current account'),
            400: errorResponse('Invalid or expired verification code'),
            409: errorResponse('Phone number already linked to a different account'),
        },
    }),
    async (c) => {
        const body = c.req.valid('json');
        // Non-null because `requireAuth()` has already 401'd a missing or
        // invalid token — same assertion every other authed route here makes.
        const uid = c.get('viewerUid')!;

        if (!(await isOtpCodeValid(body.phoneNumber, body.code))) {
            return c.json(errorEnvelope(c, 'Invalid or expired verification code', { code: 'INVALID_OTP' }), 400);
        }

        try {
            await linkPhoneToUser(uid, body.phoneNumber);
        } catch (err) {
            if (err instanceof ConflictError) {
                return c.json(errorEnvelope(c, err.message, { code: 'PHONE_IN_USE' }), 409);
            }
            throw err;
        }

        return c.json(
            { success: true as const, data: { phoneNumber: body.phoneNumber } },
            200,
        );
    },
);

/**
 * `POST /api/v1/auth/otp/revoke` — destroy the opaque session token the caller
 * presented.
 *
 * Until identity phase 1 nothing called `revokeOtpSession`: sign-out cleared
 * `localStorage` and left the server-side record alive for its full 30 days. A
 * token copied off a shared device therefore kept working long after the user
 * believed they had signed out — the exact property the opaque design exists to
 * provide, left unused.
 *
 * It matters more now that apps/web creators carry one of these too, since
 * theirs is handed over in a cookie. Signing out has to actually end the
 * session, not just forget it locally.
 *
 * Idempotent and safe for any token flavor: `revokeOtpSession` no-ops on
 * anything without the `vps_` prefix, so a Firebase-token caller gets a 200 and
 * nothing happens. Deleting an already-deleted record is also a no-op, so a
 * double sign-out is not an error.
 */
authOtpRouter.openapi(
    createAppRoute({
        method: 'post',
        path: '/revoke',
        operationId: 'revokeOtpSession',
        summary: 'Revoke the presented session token',
        description:
            'Deletes the server-side record for the opaque session token in the Authorization header, ending the session immediately. Idempotent.',
        tags: ['auth'],
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
        responses: {
            200: jsonResponse(z.object({ revoked: z.boolean() }), 'Session revoked'),
        },
    }),
    async (c) => {
        // Re-read the header rather than taking a token off the context: the
        // context carries the *decoded* session, not the credential, and this
        // route's whole job is to destroy the exact string presented.
        const header = c.req.header('authorization') ?? '';
        const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

        await revokeOtpSession(token);

        return c.json({ success: true as const, data: { revoked: true } }, 200);
    },
);
