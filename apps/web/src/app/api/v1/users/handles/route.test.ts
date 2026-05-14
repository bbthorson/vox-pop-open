import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/users', () => ({
  userService: { getAllPublicHandles: vi.fn() },
}));

import { userService } from '@/services/users';
import { GET } from './route';

describe('GET /api/v1/users/handles', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the list of handles under `data`', async () => {
    vi.mocked(userService.getAllPublicHandles).mockResolvedValue(['alice', 'bob']);
    const req = new NextRequest('http://localhost/api/v1/users/handles');
    const res = await GET(req, {});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true, data: ['alice', 'bob'] });
  });
});
