import { OpenAPIHono, z } from '@hono/zod-openapi';
import twilio from 'twilio';
import { getAdminAuth, getAdminDb, isUsingEmulator } from '../../../lib/firebase-admin.js';
import { rateLimit, RATE_LIMITS, checkRateLimit } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { loadUserProfile } from '../../outbound/firebase/user-profile-read.js';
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
        const twilioContext = getTwilioVerifyClient();

        // 1. Verify 6-digit OTP code
        if (!twilioContext || isUsingEmulator()) {
            // In dev/emulator mode, allow magic code '123456'
            if (body.code !== '123456' && process.env.NODE_ENV !== 'test') {
                return c.json(errorEnvelope(c, 'Invalid verification code', { code: 'INVALID_OTP' }), 400);
            }
        } else {
            try {
                const check = await twilioContext.client.verify.v2
                    .services(twilioContext.serviceSid)
                    .verificationChecks.create({ to: body.phoneNumber, code: body.code });

                if (check.status !== 'approved') {
                    return c.json(errorEnvelope(c, 'Invalid or expired verification code', { code: 'INVALID_OTP' }), 400);
                }
            } catch (err) {
                logger.error({ err, phoneNumber: body.phoneNumber }, '[auth-otp] Verification check failed');
                return c.json(errorEnvelope(c, 'Failed to verify code', { code: 'INVALID_OTP' }), 400);
            }
        }

        // 2. Fetch or create user record via Firebase Admin Auth
        const auth = getAdminAuth();
        const db = getAdminDb();
        let userRecord;

        try {
            userRecord = await auth.getUserByPhoneNumber(body.phoneNumber);
        } catch {
            userRecord = await auth.createUser({
                phoneNumber: body.phoneNumber,
            });
        }

        // Ensure user document exists in Firestore
        const userDocRef = db.collection('users').doc(userRecord.uid);
        const userDoc = await userDocRef.get();

        if (!userDoc.exists) {
            await userDocRef.set({
                phoneNumber: body.phoneNumber,
                status: 'active',
                createdAt: new Date(),
                updatedAt: new Date(),
                stats: { followers: 0, following: 0, prompts: 0 },
            });
        }

        // 3. Hydrate user self-profile
        const profile = await loadUserProfile(userRecord.uid);
        const userSelfProfile = {
            id: userRecord.uid,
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

        // 4. Mint custom session token
        const sessionToken = await auth.createCustomToken(userRecord.uid);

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
