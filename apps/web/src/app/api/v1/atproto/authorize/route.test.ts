import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, parseResponse, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@vox-pop/bff-client/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@vox-pop/bff-client/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@vox-pop/bff-client/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

const mockAuthorize = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
  getAtprotoOAuthClient: () => ({
    authorize: mockAuthorize,
  }),
  resolveAtprotoBaseUrl: () => 'https://voxpop.app',
}));

import { getAuthenticatedUid } from '@vox-pop/bff-client/auth-helper';
import { POST } from './route';

describe('POST /api/v1/atproto/authorize', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/atproto/authorize', { method: 'POST', body: { handle: 'brad.bsky.social' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for short handle', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/atproto/authorize', { method: 'POST', body: { handle: 'ab' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('returns authorization URL', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockAuthorize.mockResolvedValue(new URL('https://bsky.social/oauth/authorize?state=abc'));
    const req = createTestRequest('/api/v1/atproto/authorize', { method: 'POST', body: { handle: 'brad.bsky.social' } });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    // Standard envelope: `{ success: true, data: { url } }`.
    expect(data).toHaveProperty('success', true);
    expect((data as { data: { url: string } }).data.url).toContain('bsky.social');
  });
});
