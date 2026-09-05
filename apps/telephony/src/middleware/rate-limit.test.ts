import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

/**
 * Rate limiting for telephony (launch audit blocker 6).
 *
 * There was none — not a preset that was too loose, no middleware at all — in
 * the one tier where every route spends money: a billed Twilio Lookup per
 * request, a recurring number purchase, a billed outbound PSTN call to a
 * caller-chosen number, and an SMS.
 */

vi.mock('../lib/api-client.js', async (orig) => {
    const actual = await orig<typeof import('../lib/api-client.js')>();
    return { ...actual, apiRequest: vi.fn() };
});

process.env.LOG_LEVEL = 'silent';

const { apiRequest, ApiClientError } = await import('../lib/api-client.js');
const { rateLimit, checkRateLimit, TELEPHONY_RATE_LIMITS } = await import('./rate-limit.js');
const { requestId } = await import('./request-id.js');

function appWith(subject: () => string | null) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/thing', rateLimit(TELEPHONY_RATE_LIMITS.spend, subject), (c) => c.json({ ok: true }));
    return a;
}

beforeEach(() => {
    vi.mocked(apiRequest).mockReset();
});

describe('checkRateLimit', () => {
    it('asks the BFF, with system auth and the preset it was given', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: { allowed: true } });

        await checkRateLimit('u-1', TELEPHONY_RATE_LIMITS.spend, 'req-1');

        const [path, opts] = vi.mocked(apiRequest).mock.calls[0];
        expect(path).toBe('/api/v1/system/rate-limit/check');
        expect(opts).toMatchObject({
            method: 'POST',
            // A Worker has no shared memory between isolates, so an in-process
            // counter would limit nothing. The BFF owns the counter and this
            // shares its buckets.
            auth: { mode: 'system' },
            body: { limit: 5, windowMs: 60 * 60 * 1000 },
            requestId: 'req-1',
        });
        expect((opts as { body: { key: string } }).body.key).toBe('ratelimit_telephony_spend_u-1');
    });

    it('refuses when the BFF says 429', async () => {
        vi.mocked(apiRequest).mockRejectedValue(
            new ApiClientError(429, '/api/v1/system/rate-limit/check', 'rate limited'),
        );

        expect(await checkRateLimit('u-1', TELEPHONY_RATE_LIMITS.spend)).toBe(false);
    });

    it('fails OPEN when the check itself fails', async () => {
        // A BFF that is down must not take the inbound call path with it: a
        // caller who cannot leave a voicemail because a rate-limit *check*
        // failed has lost something real, while an unlimited window during an
        // outage is a cost risk bounded by the outage. Same call
        // `packages/bff-client/rate-limit.ts` makes for apps/web.
        vi.mocked(apiRequest).mockRejectedValue(new Error('ECONNRESET'));

        expect(await checkRateLimit('u-1', TELEPHONY_RATE_LIMITS.spend)).toBe(true);
    });

    it('sanitises a subject the BFF key schema would reject', async () => {
        // The BFF 400s a key containing a slash, and a 400 fails open — so an
        // unsanitised subject would silently disable the limit rather than
        // enforce it.
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: { allowed: true } });

        await checkRateLimit('sip:a/b@example.com', TELEPHONY_RATE_LIMITS.caller);

        const key = (vi.mocked(apiRequest).mock.calls[0][1] as { body: { key: string } }).body.key;
        expect(key).not.toContain('/');
    });
});

describe('rateLimit middleware', () => {
    it('passes the request through when allowed', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: { allowed: true } });

        const res = await appWith(() => 'u-1').request('/thing');
        expect(res.status).toBe(200);
    });

    it('429s with the envelope and RATE_LIMITED, without running the handler', async () => {
        vi.mocked(apiRequest).mockRejectedValue(
            new ApiClientError(429, '/api/v1/system/rate-limit/check', 'rate limited'),
        );

        const res = await appWith(() => 'u-1').request('/thing');

        expect(res.status).toBe(429);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe('RATE_LIMITED');
    });

    it('skips the check when there is nothing to key on', async () => {
        // A withheld caller ID has no subject. Deliberately NOT bucketed under
        // a shared fallback key — that would let one anonymous caller exhaust
        // every anonymous caller's allowance, which is worse than not limiting.
        const res = await appWith(() => null).request('/thing');

        expect(res.status).toBe(200);
        expect(apiRequest).not.toHaveBeenCalled();
    });

    it('keys the presets apart, so a read cannot exhaust a spend allowance', async () => {
        vi.mocked(apiRequest).mockResolvedValue({ success: true, data: { allowed: true } });

        await checkRateLimit('u-1', TELEPHONY_RATE_LIMITS.read);
        await checkRateLimit('u-1', TELEPHONY_RATE_LIMITS.spend);

        const keys = vi
            .mocked(apiRequest)
            .mock.calls.map(([, o]) => (o as { body: { key: string } }).body.key);
        expect(new Set(keys).size).toBe(2);
    });
});
