import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, parseResponse, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/ivr', () => ({
  lookupLineType: vi.fn(),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { lookupLineType } from '@/services/ivr';
import { GET } from './route';

describe('GET /api/v1/users/me/phone-lookup', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/phone-lookup?phone=%2B15551234567');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid phone number', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me/phone-lookup?phone=abc');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('returns line type data for valid phone', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(lookupLineType).mockResolvedValue({ lineType: 'mobile', carrier: 'Verizon' } as never);
    const req = createTestRequest('/api/v1/users/me/phone-lookup?phone=%2B15551234567');
    const res = await GET(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});
