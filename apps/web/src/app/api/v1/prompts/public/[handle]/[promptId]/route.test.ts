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
  userService: { getUserData: vi.fn() },
}));
vi.mock('@/services/prompts', () => ({
  promptService: { getPromptData: vi.fn() },
}));

import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { GET } from './route';

describe('GET /api/v1/prompts/public/:handle/:promptId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when user not found', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue(null);
    vi.mocked(promptService.getPromptData).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/prompts/public/nobody/p-1');
    const res = await GET(req, { params: Promise.resolve({ handle: 'nobody', promptId: 'p-1' }) });
    expect(res.status).toBe(404);
  });

  it('returns 404 when prompt is not live', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ id: 'user-1', handle: 'brad' } as never);
    vi.mocked(promptService.getPromptData).mockResolvedValue({ record: { authorId: 'user-1', status: 'archived' } } as never);
    const req = new NextRequest('http://localhost/api/v1/prompts/public/brad/p-1');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad', promptId: 'p-1' }) });
    expect(res.status).toBe(404);
  });

  it('returns public prompt data', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ id: 'user-1', handle: 'brad' } as never);
    vi.mocked(promptService.getPromptData).mockResolvedValue({ record: { authorId: 'user-1', status: 'live' } } as never);
    const req = new NextRequest('http://localhost/api/v1/prompts/public/brad/p-1');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad', promptId: 'p-1' }) });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true });
  });
});
