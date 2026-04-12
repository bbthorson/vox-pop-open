import { vi, describe, it, expect, beforeEach } from 'vitest';
import { POST } from './route';
import { NextRequest, NextResponse } from 'next/server';

// Mock dependencies
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn().mockReturnValue(null),
}));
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
vi.mock('@/services/replies', () => ({
  replyService: {
    getReplyRecord: vi.fn(),
  },
}));
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptRecord: vi.fn(),
  },
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(() => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        update: vi.fn(),
      })),
    })),
  })),
  // Add other mocks if needed by getAdminDb
  getAdminAuth: vi.fn(),
}));

// Need to import after mocks
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit } from '@/lib/api/rate-limit';
import { replyService } from '@/services/replies';
import { promptService } from '@/services/prompts';
import { ReplyRecord, PromptRecord } from 'shared/types/records';

describe('POST /api/v1/replies/update-author-data', () => {
  let req: NextRequest;
  const mockBody = {
    replyId: 'reply-123',
    data: {
      authorRating: 5,
    },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    req = {
      json: vi.fn().mockResolvedValue(mockBody),
      headers: new Headers({
        'content-type': 'application/json',
        'origin': 'http://localhost:3000',
      }),
      nextUrl: {
        origin: 'http://localhost:3000',
      },
      method: 'POST',
    } as unknown as NextRequest;
  });

  it('should return 401 if not authenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

    const res = await POST(req, { params: Promise.resolve({}) });
    const data = await res.json();

    expect(res.status).toBe(401);
    expect(data.message).toBe('Unauthorized');
  });

  it('should return 429 if rate limit exceeded', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-123');
    vi.mocked(rateLimit).mockResolvedValue(new Response('Too many requests', { status: 429 }) as unknown as NextResponse<{ status: string; message: string; }>);

    const res = await POST(req, { params: Promise.resolve({}) });

    expect(res.status).toBe(429);
  });

  it('should return 404 if reply not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-123');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue(null);

    const res = await POST(req, { params: Promise.resolve({}) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.message).toContain('Reply with ID reply-123 not found');
  });

  it('should return 404 if prompt not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-123');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue({ promptId: 'prompt-123' } as unknown as ReplyRecord);
    vi.mocked(promptService.getPromptRecord).mockResolvedValue(null);

    const res = await POST(req, { params: Promise.resolve({}) });
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(data.message).toContain('Parent prompt not found');
  });

  it('should return 403 if user is not the prompt owner', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-123');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue({ promptId: 'prompt-123' } as unknown as ReplyRecord);
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'other-user' } as unknown as PromptRecord);

    const res = await POST(req, { params: Promise.resolve({}) });
    const data = await res.json();

    expect(res.status).toBe(403);
    expect(data.message).toContain('Forbidden');
  });

  it('should return 200 and success if everything is valid', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-123');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue({ promptId: 'prompt-123' } as unknown as ReplyRecord);
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'user-123' } as unknown as PromptRecord);

    const res = await POST(req, { params: Promise.resolve({}) });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe('success');
  });
});
