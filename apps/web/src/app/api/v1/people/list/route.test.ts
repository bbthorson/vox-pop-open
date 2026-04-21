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
vi.mock('@/services/feeds', () => ({
  feedService: { getPeopleList: vi.fn() },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { feedService } from '@/services/feeds';
import { GET } from './route';

const mockedGetAuth = vi.mocked(getAuthenticatedUid);
const mockedGetPeopleList = vi.mocked(feedService.getPeopleList);

describe('GET /api/v1/people/list', () => {
    beforeEach(() => vi.clearAllMocks());

    it('returns 401 when unauthenticated', async () => {
        mockedGetAuth.mockResolvedValue(null);
        const req = createTestRequest('/api/v1/people/list');
        const res = await GET(req, createParams({}));
        expect(res.status).toBe(401);
    });

    it('returns {success, data: EnrichedReplier[]} when authenticated (personal context)', async () => {
        mockedGetAuth.mockResolvedValue('user-1');
        mockedGetPeopleList.mockResolvedValue([
            {
                profile: { id: 'replier-1', handle: 'replier-one' },
                totalReplies: 3,
                lastReplyDate: '2026-04-20T00:00:00.000Z',
                firstReplyAt: '2026-04-10T00:00:00.000Z',
            },
        ]);
        const req = createTestRequest('/api/v1/people/list');
        const res = await GET(req, createParams({}));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        expect(body.data).toHaveLength(1);
        expect(body.data[0].profile.id).toBe('replier-1');
        // No orgId in the query means personal context (null).
        expect(mockedGetPeopleList).toHaveBeenCalledWith('user-1', null);
    });

    it('passes orgId through to the service when present in the query string', async () => {
        mockedGetAuth.mockResolvedValue('user-1');
        mockedGetPeopleList.mockResolvedValue([]);
        const req = createTestRequest('/api/v1/people/list?orgId=org-42');
        const res = await GET(req, createParams({}));

        expect(res.status).toBe(200);
        expect(mockedGetPeopleList).toHaveBeenCalledWith('user-1', 'org-42');
    });

    it('treats an empty orgId query param as personal (null) context', async () => {
        mockedGetAuth.mockResolvedValue('user-1');
        mockedGetPeopleList.mockResolvedValue([]);
        const req = createTestRequest('/api/v1/people/list?orgId=');
        const res = await GET(req, createParams({}));

        expect(res.status).toBe(200);
        expect(mockedGetPeopleList).toHaveBeenCalledWith('user-1', null);
    });
});
