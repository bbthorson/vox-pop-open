import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { GET } from './route';

// Mocks
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: {
    write: { limit: 10, windowMs: 15 * 60 * 1000 },
    read: { limit: 60, windowMs: 60 * 1000 },
    auth: { limit: 5, windowMs: 60 * 1000 },
    hourly: { limit: 20, windowMs: 60 * 60 * 1000 },
    sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
    burst: { limit: 20, windowMs: 60 * 1000 },
    standard: { limit: 10, windowMs: 60 * 1000 },
  },
}));
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptData: vi.fn(),
  },
}));
vi.mock('@/services/replies', () => ({
  replyService: {
    getRepliesForPrompt: vi.fn(),
  },
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));

import { rateLimit } from '@/lib/api/rate-limit';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';

const buildPrompt = (overrides: {
  id?: string;
  authorId?: string;
  status?: 'live' | 'archived' | 'deleted';
  visibility?: 'public' | 'private' | 'archived';
}) => ({
  record: {
    id: overrides.id ?? 'prompt-1',
    authorId: overrides.authorId ?? 'owner-uid',
    status: overrides.status ?? 'live',
  },
  author: { id: overrides.authorId ?? 'owner-uid' },
  visibility: overrides.visibility ?? 'public',
});

describe('GET /api/v1/replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(rateLimit).mockResolvedValue(null);
  });

  it('should call rateLimit', async () => {
    const req = new NextRequest('http://localhost/api/v1/replies?promptId=123');

    await GET(req, { params: {} });

    expect(rateLimit).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ limit: 60, windowMs: 60 * 1000 })
    );
  });

  it('should return 429 if rate limit exceeded', async () => {
    const req = new NextRequest('http://localhost/api/v1/replies?promptId=123');

    const mockResponse = new NextResponse('Too many requests', { status: 429 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(rateLimit).mockResolvedValue(mockResponse as any);

    const response = await GET(req, { params: {} });

    expect(response).toBe(mockResponse);
    expect(response.status).toBe(429);
  });

  describe('private-prompt visibility gate', () => {
    it('returns 404 when a non-owner requests replies on a private prompt', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(promptService.getPromptData).mockResolvedValue(buildPrompt({ visibility: 'private' }) as any);
      vi.mocked(getAuthenticatedUid).mockResolvedValue('non-owner-uid');

      const req = new NextRequest('http://localhost/api/v1/replies?promptId=prompt-1');
      const response = await GET(req, { params: {} });

      expect(response.status).toBe(404);
      expect(replyService.getRepliesForPrompt).not.toHaveBeenCalled();
    });

    it('returns 404 when an anonymous viewer requests replies on a private prompt', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(promptService.getPromptData).mockResolvedValue(buildPrompt({ visibility: 'private' }) as any);
      vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

      const req = new NextRequest('http://localhost/api/v1/replies?promptId=prompt-1');
      const response = await GET(req, { params: {} });

      expect(response.status).toBe(404);
      expect(replyService.getRepliesForPrompt).not.toHaveBeenCalled();
    });

    it('returns 200 + replies when the owner requests their own private prompt', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(promptService.getPromptData).mockResolvedValue(buildPrompt({ visibility: 'private', authorId: 'owner-uid' }) as any);
      vi.mocked(getAuthenticatedUid).mockResolvedValue('owner-uid');
      vi.mocked(replyService.getRepliesForPrompt).mockResolvedValue([]);

      const req = new NextRequest('http://localhost/api/v1/replies?promptId=prompt-1');
      const response = await GET(req, { params: {} });

      expect(response.status).toBe(200);
      expect(replyService.getRepliesForPrompt).toHaveBeenCalledOnce();
    });

    it('returns 200 + replies when a non-owner requests a live public prompt', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(promptService.getPromptData).mockResolvedValue(buildPrompt({ visibility: 'public', status: 'live' }) as any);
      vi.mocked(getAuthenticatedUid).mockResolvedValue('non-owner-uid');
      vi.mocked(replyService.getRepliesForPrompt).mockResolvedValue([]);

      const req = new NextRequest('http://localhost/api/v1/replies?promptId=prompt-1');
      const response = await GET(req, { params: {} });

      expect(response.status).toBe(200);
      expect(replyService.getRepliesForPrompt).toHaveBeenCalledOnce();
    });

    it('returns 404 when a non-owner requests an archived prompt', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(promptService.getPromptData).mockResolvedValue(buildPrompt({ visibility: 'public', status: 'archived' }) as any);
      vi.mocked(getAuthenticatedUid).mockResolvedValue('non-owner-uid');

      const req = new NextRequest('http://localhost/api/v1/replies?promptId=prompt-1');
      const response = await GET(req, { params: {} });

      expect(response.status).toBe(404);
      expect(replyService.getRepliesForPrompt).not.toHaveBeenCalled();
    });
  });
});
