import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/feeds', () => ({
  feedService: { resolveHandle: vi.fn() },
}));

import { feedService } from '@/services/feeds';
import { GET } from './route';

describe('GET /api/v1/resolve/:handle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns null data when handle does not resolve', async () => {
    vi.mocked(feedService.resolveHandle).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/resolve/ghost');
    const res = await GET(req, { params: Promise.resolve({ handle: 'ghost' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true, data: null });
  });

  it('returns the user resolution', async () => {
    vi.mocked(feedService.resolveHandle).mockResolvedValue({ type: 'user', profile: { id: 'u1', handle: 'brad' } } as never);
    const req = new NextRequest('http://localhost/api/v1/resolve/brad');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.type).toBe('user');
  });
});
