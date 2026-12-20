import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import {
    confirmCallerVerificationToken,
    confirmLatestCallerVerificationByPhone,
    getCallerVerification,
    setSmsOptOut,
    startCallerVerification,
} from '../../outbound/postgres/caller-verification-store.js';

/**
 * Caller-ID post-call verification & SMS opt-out routes
 * (`specs/future/atproto-first-replies.md` § 3.4), plus the anonymous
 * auth-gate measurement beacon (§ 2).
 */

const PhoneSchema = z.string().regex(/^\+[1-9]\d{6,14}$/, 'phoneNumber must be E.164');
const TokenSchema = z.string().min(8).max(128).regex(/^[A-Za-z0-9_-]+$/);

const OPT_OUT_WORDS = new Set(['STOP', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'STOPALL']);
const OPT_IN_WORDS = new Set(['START', 'UNSTOP']);
const CONFIRM_WORDS = new Set(['YES', 'Y', 'CONFIRM']);

export const systemCallerVerificationRoute = new Hono();

systemCallerVerificationRoute.post(
    '/start',
    requireSystemAuth({ callers: ['telephony'] }),
    async (c) => {
        const body = await c.req.json().catch(() => null);
        const parsed = z
            .object({
                phoneNumber: PhoneSchema,
                unverifiedUid: z.string().min(1).max(128),
                promptPostId: z.string().min(1).max(256),
                creatorHandle: z.string().min(1).max(256).optional(),
            })
            .safeParse(body);
        if (!parsed.success) {
            return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
        }

        const result = await startCallerVerification(parsed.data);
        return c.json({ success: true as const, data: result }, 200);
    },
);

systemCallerVerificationRoute.post(
    '/sms-reply',
    requireSystemAuth({ callers: ['telephony'] }),
    async (c) => {
        const body = await c.req.json().catch(() => null);
        const parsed = z
            .object({
                phoneNumber: PhoneSchema,
                body: z.string().max(1000),
            })
            .safeParse(body);
        if (!parsed.success) {
            return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
        }

        const word = parsed.data.body.trim().toUpperCase();
        if (OPT_OUT_WORDS.has(word)) {
            await setSmsOptOut(parsed.data.phoneNumber, true);
            return c.json({ success: true as const, data: { action: 'opted_out' as const } }, 200);
        }
        if (OPT_IN_WORDS.has(word)) {
            await setSmsOptOut(parsed.data.phoneNumber, false);
            return c.json({ success: true as const, data: { action: 'opted_in' as const } }, 200);
        }
        if (CONFIRM_WORDS.has(word)) {
            const verified = await confirmLatestCallerVerificationByPhone(parsed.data.phoneNumber);
            return c.json(
                { success: true as const, data: { action: verified ? ('verified' as const) : ('ignored' as const) } },
                200,
            );
        }
        return c.json({ success: true as const, data: { action: 'ignored' as const } }, 200);
    },
);

export const callerVerificationRoute = new Hono();

callerVerificationRoute.get('/:token', rateLimit(RATE_LIMITS.read), async (c) => {
    const parsed = TokenSchema.safeParse(c.req.param('token'));
    if (!parsed.success) return c.json(errorEnvelope(c, 'Invalid token'), 400);

    const status = await getCallerVerification(parsed.data);
    if (!status) return c.json(errorEnvelope(c, 'Verification link not found'), 404);
    return c.json({ success: true as const, data: status }, 200);
});

callerVerificationRoute.post('/:token/confirm', rateLimit(RATE_LIMITS.write), async (c) => {
    const parsed = TokenSchema.safeParse(c.req.param('token'));
    if (!parsed.success) return c.json(errorEnvelope(c, 'Invalid token'), 400);

    const result = await confirmCallerVerificationToken(parsed.data);
    if (result.status === 'not_found') {
        return c.json(errorEnvelope(c, 'Verification link not found'), 404);
    }
    if (result.status === 'expired') {
        return c.json(errorEnvelope(c, 'Verification link has expired'), 410);
    }
    return c.json({ success: true as const, data: { status: 'verified' as const } }, 200);
});

export const authGateMetricsRoute = new Hono();

const AuthGateMetricSchema = z.object({
    event: z.enum(['gate_open', 'method_selected', 'auth_completed']),
    method: z.enum(['atproto', 'phone']),
    defaultMethod: z.enum(['atproto', 'phone']),
    surface: z.enum(['prompt_page', 'embed']),
});

authGateMetricsRoute.post('/auth-gate', rateLimit(RATE_LIMITS.burst), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = AuthGateMetricSchema.safeParse(body);
    if (!parsed.success) return c.json(errorEnvelope(c, 'Invalid metric payload'), 400);

    logger.info({ metric: 'auth_gate', ...parsed.data }, '[metrics] auth_gate');
    return c.json({ success: true as const, data: null }, 200);
});
