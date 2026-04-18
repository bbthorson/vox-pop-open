import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/users', () => ({
  userService: { getUserData: vi.fn() },
}));
vi.mock('@/services/prompts', () => ({
  promptService: { getPromptsForUser: vi.fn() },
}));

import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { GET } from './route';

describe('GET /api/v1/users/:handle/prompts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when user does not resolve', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue(null);
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/users/ghost/prompts');
    const res = await GET(req, { params: Promise.resolve({ handle: 'ghost' }) });
    expect(res.status).toBe(404);
  });

  it('passes publicOnly=true when requester is not the owner', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ id: 'u1', handle: 'brad' } as never);
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    vi.mocked(promptService.getPromptsForUser).mockResolvedValue([]);
    const req = new NextRequest('http://localhost/api/v1/users/brad/prompts');
    await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(promptService.getPromptsForUser).toHaveBeenCalledWith('u1', 20, undefined, true);
  });

  it('passes publicOnly=false when requester is the owner', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ id: 'u1', handle: 'brad' } as never);
    vi.mocked(getAuthenticatedUid).mockResolvedValue('u1');
    vi.mocked(promptService.getPromptsForUser).mockResolvedValue([]);
    const req = new NextRequest('http://localhost/api/v1/users/brad/prompts');
    await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(promptService.getPromptsForUser).toHaveBeenCalledWith('u1', 20, undefined, false);
  });

  it('returns 400 on invalid limit (e.g. limit=0 would otherwise crash nextCursor)', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/users/brad/prompts?limit=0');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(res.status).toBe(400);
    // User lookup and service call should be short-circuited by the bad input
    expect(userService.getUserData).not.toHaveBeenCalled();
    expect(promptService.getPromptsForUser).not.toHaveBeenCalled();
  });

  it('returns nextCursor=null when zero prompts are returned (empty-page guard)', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ id: 'u1', handle: 'brad' } as never);
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    vi.mocked(promptService.getPromptsForUser).mockResolvedValue([]);
    const req = new NextRequest('http://localhost/api/v1/users/brad/prompts');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.nextCursor).toBeNull();
  });
});
