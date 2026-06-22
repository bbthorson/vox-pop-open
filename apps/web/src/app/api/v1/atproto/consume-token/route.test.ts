import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createTestRequest } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));

// vi.mock is hoisted — reference the imported module, not outer variables.
vi.mock('@vox-pop/web-api/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: {
        write: { limit: 10, windowMs: 15 * 60 * 1000 },
        read: { limit: 60, windowMs: 60 * 1000 },
        auth: { limit: 5, windowMs: 60 * 1000 },
        hourly: { limit: 20, windowMs: 60 * 60 * 1000 },
        sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
        burst: { limit: 20, windowMs: 60 * 1000 },
        standard: { limit: 10, windowMs: 60 * 1000 },
    },
}));

import { rateLimit, RATE_LIMITS } from '@vox-pop/web-api/rate-limit';
import { GET } from './route';

describe('GET /api/v1/atproto/consume-token', () => {
    beforeEach(() => {
        vi.mocked(rateLimit).mockResolvedValue(null); // not rate-limited by default
    });

    it('applies RATE_LIMITS.burst rate limiting', async () => {
        const req = createTestRequest('/api/v1/atproto/consume-token');
        await GET(req);
        expect(rateLimit).toHaveBeenCalledWith(req, RATE_LIMITS.burst);
    });

    it('returns 429 when rate limit is exhausted', async () => {
        const tooManyReqs = NextResponse.json(
            { error: 'Too many requests' },
            { status: 429 },
        );
        vi.mocked(rateLimit).mockResolvedValue(tooManyReqs);

        const req = createTestRequest('/api/v1/atproto/consume-token');
        const res = await GET(req);
        expect(res.status).toBe(429);
    });

    it('returns 400 when the pending-token cookie is absent', async () => {
        const req = createTestRequest('/api/v1/atproto/consume-token');
        const res = await GET(req);
        expect(res.status).toBe(400);
        // Standard error envelope: `{ success: false, error: { message } }`.
        const body = await res.json();
        expect(body.error.message).toMatch(/No pending token/);
    });
});
