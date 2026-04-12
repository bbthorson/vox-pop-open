import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, MOCK_RATE_LIMITS } from '@/test/api-helpers';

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

const mockDocGet = vi.fn();
const mockDocSet = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        collection: vi.fn(() => ({
          doc: vi.fn(() => ({
            get: mockDocGet,
            set: mockDocSet,
          })),
        })),
      })),
    })),
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { GET, POST } from './route';

describe('GET /api/v1/people/:handle/notes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/people/brad/notes');
    const res = await GET(req, createParams({ handle: 'brad' }));
    expect(res.status).toBe(401);
  });

  it('returns notes data', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ notes: 'Great person', tags: ['vip'] }) });
    const req = createTestRequest('/api/v1/people/brad/notes');
    const res = await GET(req, createParams({ handle: 'brad' }));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/v1/people/:handle/notes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves notes successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockDocSet.mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/people/brad/notes', { method: 'POST', body: { notes: 'Updated notes' } });
    const res = await POST(req, createParams({ handle: 'brad' }));
    expect(res.status).toBe(200);
  });
});
