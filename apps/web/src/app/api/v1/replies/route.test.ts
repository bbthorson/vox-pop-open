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

describe('GET /api/v1/replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should call rateLimit', async () => {
    const req = new NextRequest('http://localhost/api/v1/replies?promptId=123');

    // Mock rateLimit to return null (success)
    vi.mocked(rateLimit).mockResolvedValue(null);

    // Call the handler
    await GET(req, { params: {} });

    // Verify rateLimit was called
    expect(rateLimit).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ limit: 60, windowMs: 60 * 1000 })
    );
  });

  it('should return 429 if rate limit exceeded', async () => {
    const req = new NextRequest('http://localhost/api/v1/replies?promptId=123');

    // Mock rateLimit to return a 429 response
    const mockResponse = new NextResponse('Too many requests', { status: 429 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(rateLimit).mockResolvedValue(mockResponse as any);

    const response = await GET(req, { params: {} });

    expect(response).toBe(mockResponse);
    expect(response.status).toBe(429);
  });
});
