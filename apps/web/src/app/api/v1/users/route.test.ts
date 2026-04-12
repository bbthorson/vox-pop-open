import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

const mockQueryGet = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      startAfter: vi.fn().mockReturnThis(),
      get: mockQueryGet,
    })),
  }),
}));

import { GET } from './route';

describe('GET /api/v1/users', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns empty list when no users', async () => {
    mockQueryGet.mockResolvedValue({ docs: [] });
    const req = new NextRequest('http://localhost/api/v1/users');
    const res = await GET(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.users).toEqual([]);
  });
});
