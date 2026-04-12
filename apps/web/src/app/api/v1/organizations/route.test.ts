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
vi.mock('@/services/organizations', () => ({
  organizationService: {
    getOrganizationBySlug: vi.fn(),
    createOrganization: vi.fn(),
  },
}));
vi.mock('@/services/hydration', () => ({
  hydrationService: {
    hydrateOrganization: vi.fn(),
  },
}));

const mockHandleDocGet = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        get: mockHandleDocGet,
      })),
    })),
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { hydrationService } from '@/services/hydration';
import { POST } from './route';

describe('POST /api/v1/organizations', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/organizations', {
      method: 'POST',
      body: { name: 'Test Org', slug: 'test-org' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid data', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/organizations', {
      method: 'POST',
      body: { name: 'AB', slug: 'INVALID SLUG!' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('returns 409 when slug is taken by another org', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue({ id: 'existing' } as never);
    const req = createTestRequest('/api/v1/organizations', {
      method: 'POST',
      body: { name: 'Test Org', slug: 'taken-slug' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(409);
  });

  it('returns 409 when slug is taken by a user handle', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
    mockHandleDocGet.mockResolvedValue({ exists: true });
    const req = createTestRequest('/api/v1/organizations', {
      method: 'POST',
      body: { name: 'Test Org', slug: 'taken-handle' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(409);
  });

  it('creates org successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
    mockHandleDocGet.mockResolvedValue({ exists: false });
    const orgRecord = { id: 'org-1', name: 'Test Org', slug: 'test-org' };
    vi.mocked(organizationService.createOrganization).mockResolvedValue(orgRecord as never);
    vi.mocked(hydrationService.hydrateOrganization).mockResolvedValue({ ...orgRecord, members: [] } as never);

    const req = createTestRequest('/api/v1/organizations', {
      method: 'POST',
      body: { name: 'Test Org', slug: 'test-org' },
    });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);

    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
    expect(organizationService.createOrganization).toHaveBeenCalledWith('user-1', expect.objectContaining({ name: 'Test Org', slug: 'test-org' }));
  });
});
