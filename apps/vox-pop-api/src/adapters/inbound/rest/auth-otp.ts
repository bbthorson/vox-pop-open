import { OpenAPIHono, z } from '@hono/zod-openapi';
import twilio from 'twilio';
import { isLocalDevStack, isProduction } from '../../../lib/runtime-env.js';
import { rateLimit, RATE_LIMITS, checkRateLimit } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { phoneOtpRateLimitKey } from '../../../lib/phone-rate-limit-key.js';
import { classifyOtpSendFailure } from '../../../lib/twilio-verify-errors.js';
import {
    allowedOtpCallingCodes,
    isAllowedOtpDestination,
} from '../../../lib/otp-geo-permissions.js';
import {
    AccountUnavailableError,
    issueSession,
} from '../../../lib/identity/issue-session.js';
import { requireAuth } from '../../../middleware/auth.js';
import { ConflictError } from 'shared/errors';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import {
    ensureUserForPhone,
    linkPhoneToUser,
    loadUserProfile,
} from '../../../lib/ports/bindings.js';

const SendOtpBodySchema = z.object({
    phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number').openapi({
        example: '+15551234567',
        description: 'E.164 format phone number',
    }),
    captchaToken: z.string().max(2048).optional().openapi({
        description: 'Cloudflare Turnstile token',
    }),
});

const SendOtpDataSchema = z.object({
    status: z.string(),
    phoneNumber: z.string(),
});

const VerifyOtpBodySchema = z.object({
    phoneNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number').openapi({
        example: '+15551234567',
    }),
    code: z.string().regex(/^\d{6}$/, 'Must be a 6-digit verification code').openapi({
        example: '123456',
    }),
});

export const VerifyOtpDataSchema = z.object({
    /**
     * A **responder**-audience session JWT, verified offline like every other
     * Vox Pop credential.
     *
     * It sits alone here now. A `sessionToken` field carried the opaque `vps_`
     * bearer alongside it from collapse phase 2 (issued, so the move could be a
     * pure addition) through phase 3a (unread, once apps/public switched); phase
     * 4 removed the credential and this field with it.
     *
     * There is deliberately **no refresh token**. A responder session is a
     * sitting, not a subscription; when the 12 hours are up the next reply
     * starts with another OTP. See `SESSION_POLICY` in `@vox-pop/shared`.
     */
    accessToken: z.string(),
    accessExpiresAt: z.string(),
    user: z.object({
        id: z.string(),
        phoneNumber: z.string().nullable().optional(),
        displayName: z.string().nullable().optional(),
        handle: z.string().nullable().optional(),
        /**
         * The linked AT Protocol identity. Present for a replier who signed in
         * with AT Protocol (`/auth/atproto/responder`), so the capture surface
         * can say who they are signed in as; an SMS replier has none.
         */
        bluesky: z.object({ handle: z.string(), did: z.string() }).optional(),
        avatarUrl: z.string().nullable().optional(),
        bio: z.string().nullable().optional(),
        website: z.string().nullable().optional(),
        links: z.array(z.object({ label: z.string(), url: z.string() })).optional(),
        stats: z.object({ followers: z.number(), following: z.number(), prompts: z.number() }).optional(),
        unreadReplyCount: z.number(),
        newReplierCount: z.number(),
    }),
});

const LinkOtpDataSchema = z.object({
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
 * (503, loud log), not a mode to silently switch.
 */
function maskPhoneNumber(phoneNumber: string): string {
    if (!phoneNumber) return '';
    if (phoneNumber.length <= 4) return '***';
    return `${phoneNumber.slice(0, 3)}***${phoneNumber.slice(-4)}`;
}

/**
 * True when the local-dev fallback code (`123456`) may be used instead of a
 * live Twilio Verify check.
 *
 * Explicitly prohibited in production deployments so that a stray
 * `VOXPOP_LOCAL_DEV` variable cannot unlock the bypass in prod.
 */
function isDevOtpFallbackAllowed(): boolean {
    if (isProduction()) return false;
    return isLocalDevStack() || process.env.NODE_ENV !== 'production';
}

/**
 * Check a 6-digit code against Twilio Verify.
 *
 * Extracted so `/verify` (sign in as this number) and `/link` (attach this
 * number to the account I'm already in) cannot drift on what counts as a valid
 * code — the two routes differ in what they do AFTERWARDS, and nowhere else.
 *
 * Returns a boolean rather than throwing: both call sites answer a rejected
 * code with the same 400, and an exception would make the local-dev branch
 * read as an error path when it is the normal local flow.
 */
async function isOtpCodeValid(phoneNumber: string, code: string): Promise<boolean> {
    const twilioContext = getTwilioVerifyClient();

    if (!twilioContext || isLocalDevStack()) {
        if (!isDevOtpFallbackAllowed()) {
            // Production with no Twilio Verify config. Reject every code rather
            // than fall through to the magic one — see `isDevOtpFallbackAllowed`.
            logger.error(
                { phoneNumber: maskPhoneNumber(phoneNumber) },
                '[auth-otp] Twilio Verify is not configured; refusing to validate codes in production',
            );
            return false;
        }
        // Local dev: the magic code. `NODE_ENV === 'test'` accepts anything
        // so route tests don't have to know it.
        return code === '123456' || process.env.NODE_ENV === 'test';
    }

    try {
        const check = await twilioContext.client.verify.v2
            .services(twilioContext.serviceSid)
            .verificationChecks.create({ to: phoneNumber, code });
        return check.status === 'approved';
    } catch (err) {
        logger.error({ err, phoneNumber: maskPhoneNumber(phoneNumber) }, '[auth-otp] Verification check failed');
        return false;
    }
}

/**
 * Check the Turnstile token, when a challenge is actually deployed.
 *
 * Enforcement is gated on the SECRET being bound, not on the environment,
 * because "fail closed in production" only protects something when a client
 * can produce a token to pass. No surface renders a Turnstile widget — the
 * capture sheet says so in as many words (`AuthGate.tsx`, "If Turnstile is
 * ever switched on…"), `usePhoneOtpFlow` calls `signIn` with no
 * `captchaToken`, and the field has never been populated anywhere in the
 * tree — so the old `!secret → !isProduction()` line did not make the route
 * strict, it made it **dead**: with `TURNSTILE_SECRET_KEY` unset on the
 * Worker (it is not among the twelve secrets in `wrangler.jsonc`) and
 * `NODE_ENV=production` set there, EVERY `POST /auth/otp/send` answered 400
 * `INVALID_CAPTCHA` before it reached Twilio. The public prompt page renders
 * that 400 as "That phone number doesn't look right", so the failure read as
 * the responder's typo rather than as our own missing configuration, and
 * on-site replies were impossible for everyone.
 *
 * What still guards this route: the per-IP `auth` preset (5/min) on the
 * middleware, and the per-phone-number bucket below (3/hour). Those are the
 * limits that were doing the real work the whole time.
 *
 * ⚠️ Binding `TURNSTILE_SECRET_KEY` switches enforcement ON, and every
 * current client would immediately start failing again because none of them
 * sends a token. Set it only in the same change that renders the widget.
 */
async function verifyTurnstileToken(token: string | undefined): Promise<boolean> {
    const secret = process.env.TURNSTILE_SECRET_KEY;
    if (!secret) {
        // Unconfigured is not a challenge the caller failed — see above. Say so
        // in production so an operator reading logs knows bot protection on this
        // route is rate limiting alone, rather than assuming a captcha runs.
        if (isProduction()) {
            logger.warn(
                '[auth-otp] TURNSTILE_SECRET_KEY is not set; OTP dispatch is protected by rate limits only',
            );
        }
        return true;
    }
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
        tags: ['Auth'],
        // Unauthenticated: this is how a responder gets a session at all.
        security: [],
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

        // 0. Geo-permission check before any billed Twilio Verify call (IRSF defence).
        if (!isAllowedOtpDestination(body.phoneNumber)) {
            logger.warn(
                { phoneNumber: maskPhoneNumber(body.phoneNumber), allowed: allowedOtpCallingCodes() },
                '[auth-otp] refusing OTP SMS to a destination outside OTP_ALLOWED_CALLING_CODES',
            );
            return c.json(
                errorEnvelope(c, 'SMS verification is not currently supported for this country code', {
                    code: 'UNSUPPORTED_COUNTRY',
                }),
                400,
            );
        }

        // 1. Verify Turnstile Bot Protection (only when one is deployed —
        //    see `isTurnstileConfigured`).
        const isBotCheckPassed = await verifyTurnstileToken(body.captchaToken);
        if (!isBotCheckPassed) {
            // Only reachable with a challenge deployed — the unconfigured case
            // passes above — so `INVALID_CAPTCHA` is now a true statement about
            // what happened rather than a stand-in for missing config.
            return c.json(errorEnvelope(c, 'Captcha verification failed', { code: 'INVALID_CAPTCHA' }), 400);
        }

        // 2. Per-phone-number rate limit (max 3 dispatches per hour per phone number)
        const phoneRateLimitKey = await phoneOtpRateLimitKey(body.phoneNumber);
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
        if (!twilioContext || isLocalDevStack()) {
            if (!isDevOtpFallbackAllowed()) {
                // A 200 `pending` here is worse than an error: the client shows
                // "we texted you a code" and the user waits on an SMS that was
                // never dispatched, with nothing in the response to say so.
                logger.error(
                    { phoneNumber: maskPhoneNumber(body.phoneNumber) },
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
                { phoneNumber: maskPhoneNumber(body.phoneNumber) },
                '[auth-otp] Local-dev mode — skipping live Twilio SMS dispatch',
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
            // Twilio's own code decides what the responder is told, so it is
            // logged as a top-level field. Searching the logs for
            // `twilioCode` finds every refused send without unpacking `err`.
            // See lib/twilio-verify-errors.ts for the mapping and
            // docs/listener-reply-flow.md § "When the code does not arrive".
            const failure = classifyOtpSendFailure(err);
            logger.error(
                {
                    err,
                    twilioCode: failure.twilioCode,
                    responseCode: failure.code,
                    phoneNumber: maskPhoneNumber(body.phoneNumber),
                },
                '[auth-otp] Failed to send SMS OTP via Twilio',
            );
            return c.json(errorEnvelope(c, failure.message, { code: failure.code }), failure.status);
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
        description: 'Verifies the 6-digit code, ensures the user profile exists, and returns a session token.',
        tags: ['Auth'],
        // Unauthenticated: this is how a responder gets a session at all.
        security: [],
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
            403: errorResponse('The account behind this number has been disabled'),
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
        // `created` is telephony's first-sight signal for the SMS invite and
        // means nothing on this path — a responder signing in is not a caller.
        const { uid } = await ensureUserForPhone(body.phoneNumber);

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

        // 4. Issue the session.
        //
        // Phone OTP is a **door**, not a credential type — the mistake credential
        // collapse § 1 warns about. So this goes through the same `issueSession`
        // the AT Proto callback and the mobile handoff use, and gets the same
        // pair back; only the audience differs.
        //
        // `responder`, because that is what this door proves: a phone-verified
        // visitor answering a prompt. That tier gets a 12-hour access token and
        // no refresh token — repeat replying is rare enough that a session only
        // has to cover a sitting, so there is nothing to rotate or store.
        //
        // This was the last `vps_` mint in the system, via an
        // `includeBrowserToken` flag; phase 4 removed the flag, the field it
        // populated, and the credential.
        let session;
        try {
            session = await issueSession(uid, 'responder');
        } catch (err) {
            if (!(err instanceof AccountUnavailableError)) throw err;
            return c.json(errorEnvelope(c, err.message, { code: err.code }), 403);
        }

        return c.json(
            {
                success: true as const,
                data: {
                    accessToken: session.accessToken,
                    accessExpiresAt: session.accessExpiresAt.toISOString(),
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
        tags: ['Auth'],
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

/*
 * `POST /api/v1/auth/otp/revoke` used to live here, and is **gone** as of
 * credential-collapse phase 4.
 *
 * It deleted the server-side record behind the opaque `vps_` token the caller
 * presented, which was a real sign-out while that token was a real credential.
 * With `vps_` deleted it could only ever have no-opped: it took the bearer off
 * the header, and every bearer is now a JWT, which has no record to destroy.
 *
 * **Revocation did not move — it changed shape, and the shape is the point.** A
 * JWT is verified offline, so nothing can be revoked *by presenting it*; what
 * gets revoked is the refresh family that keeps minting them, and the access
 * token's short TTL is the window in which the revocation takes effect. So:
 *
 *   - creators sign out through `DELETE /api/v1/auth/session` on apps/web,
 *     which revokes the family and clears the cookies;
 *   - apps/mobile calls `POST /api/v1/auth/session/revoke` with the refresh
 *     token it holds directly (`auth-session.ts`);
 *   - responders have nothing to revoke and never did. That tier gets a
 *     12-hour token and no refresh family, so ending a session locally is the
 *     whole of it — and a route that appeared to end it server-side was, for
 *     responders, always the reassurance rather than the mechanism.
 */
