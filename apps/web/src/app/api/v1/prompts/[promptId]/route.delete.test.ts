import { describe, it, expect, vi, beforeEach, MockedFunction, Mocked } from 'vitest';
import { NextRequest } from 'next/server';

// Mock server-only
vi.mock('server-only', () => ({}));

// Mock dependencies
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));

vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn().mockReturnValue(null),
}));

vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptRecord: vi.fn(),
    deletePrompt: vi.fn(),
  },
}));

vi.mock('@/services/organizations', () => ({
  organizationService: {
    isMember: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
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

import { DELETE } from './route';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { promptService } from '@/services/prompts';

const mockGetAuthenticatedUid = getAuthenticatedUid as MockedFunction<typeof getAuthenticatedUid>;
const mockPromptService = promptService as Mocked<typeof promptService>;

describe('DELETE /api/v1/prompts/[promptId]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return 401 if user is not authenticated', async () => {
    mockGetAuthenticatedUid.mockResolvedValue(null);
    const req = new NextRequest('http://localhost:3000/api/v1/prompts/123', { method: 'DELETE' });
    const res = await DELETE(req, { params: Promise.resolve({ promptId: '123' }) });
    
    expect(res.status).toBe(401);
  });

  it('should return 404 if prompt not found', async () => {
    mockGetAuthenticatedUid.mockResolvedValue('user1');
    mockPromptService.getPromptRecord.mockResolvedValue(null);
    
    const req = new NextRequest('http://localhost:3000/api/v1/prompts/123', { method: 'DELETE' });
    const res = await DELETE(req, { params: Promise.resolve({ promptId: '123' }) });
    
    expect(res.status).toBe(404);
  });

  it('should return 403 if user is not the author', async () => {
    mockGetAuthenticatedUid.mockResolvedValue('user2');
    // @ts-expect-error - testing partial record
    mockPromptService.getPromptRecord.mockResolvedValue({ id: '123', authorId: 'user1' });
    
    const req = new NextRequest('http://localhost:3000/api/v1/prompts/123', { method: 'DELETE' });
    const res = await DELETE(req, { params: Promise.resolve({ promptId: '123' }) });
    
    expect(res.status).toBe(403);
  });

  it('should delete prompt and return 200 on success', async () => {
    mockGetAuthenticatedUid.mockResolvedValue('user1');
    // @ts-expect-error - testing partial record
    mockPromptService.getPromptRecord.mockResolvedValue({ id: '123', authorId: 'user1' });
    mockPromptService.deletePrompt.mockResolvedValue(undefined);
    
    const req = new NextRequest('http://localhost:3000/api/v1/prompts/123', { method: 'DELETE' });
    const res = await DELETE(req, { params: Promise.resolve({ promptId: '123' }) });
    
    expect(res.status).toBe(200);
    expect(promptService.deletePrompt).toHaveBeenCalledWith('123');
  });
});
