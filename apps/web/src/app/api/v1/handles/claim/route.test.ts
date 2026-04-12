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
vi.mock('@/config/app', () => ({
  APP_CONFIG: { DOMAIN: 'voxpop.app', DEFAULT_ORG_ID: 'default-org', DEFAULT_ORG_NAME: 'VoxPop', DEFAULT_ORG_SLUG: 'voxpop', NAME: 'VoxPop' },
}));

// Mock firebase-admin (used for Timestamp.now())
vi.mock('firebase-admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase-admin')>();
  return {
    ...actual,
    firestore: {
      ...actual.firestore,
      Timestamp: { now: () => ({ seconds: 1000, nanoseconds: 0 }) },
    },
  };
});

const mockRunTransaction = vi.fn();
const mockHandleRef = { id: 'brad' };
const mockUserRef = { id: 'user-1' };
const mockOrgQuery = { empty: true };

vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn((name: string) => ({
      doc: vi.fn((id: string) => {
        if (name === 'handles') return mockHandleRef;
        if (name === 'users') return mockUserRef;
        return { get: vi.fn().mockResolvedValue({ exists: false }), collection: vi.fn(() => ({ doc: vi.fn(() => ({ get: vi.fn().mockResolvedValue({ exists: false }), set: vi.fn() })) })) };
      }),
      where: vi.fn().mockReturnValue({ limit: vi.fn().mockReturnValue({ get: vi.fn().mockResolvedValue(mockOrgQuery) }) }),
    })),
    runTransaction: mockRunTransaction,
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { POST } from './route';

describe('POST /api/v1/handles/claim', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/handles/claim', { method: 'POST', body: { handle: 'brad' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid handle format', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/handles/claim', { method: 'POST', body: { handle: 'AB' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('claims handle successfully via transaction', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockRunTransaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => {
      const t = {
        get: vi.fn().mockResolvedValue({ exists: false, data: () => undefined }),
        set: vi.fn(),
        update: vi.fn(),
      };
      return fn(t);
    });

    const req = createTestRequest('/api/v1/handles/claim', { method: 'POST', body: { handle: 'brad' } });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, handle: 'brad' });
  });

  it('returns 409 when handle is taken', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockRunTransaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => {
      const t = {
        get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ uid: 'other-user' }) }),
        set: vi.fn(),
      };
      return fn(t);
    });

    const req = createTestRequest('/api/v1/handles/claim', { method: 'POST', body: { handle: 'taken' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(409);
  });
});
