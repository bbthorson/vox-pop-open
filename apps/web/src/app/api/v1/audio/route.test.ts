import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/storage', () => ({
  StorageService: {
    extractObjectPath: vi.fn(),
    getSignedUrl: vi.fn(),
  },
}));

const mockPromptDocGet = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        get: mockPromptDocGet,
      })),
    })),
  }),
}));

import { StorageService } from '@/services/storage';
import { GET } from './route';

describe('GET /api/v1/audio', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 400 when url param is missing', async () => {
    const req = new NextRequest('http://localhost/api/v1/audio');
    const res = await GET(req, {} as never);
    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid audio URL', async () => {
    vi.mocked(StorageService.extractObjectPath).mockReturnValue(null);
    const req = new NextRequest('http://localhost/api/v1/audio?url=https://evil.com/file.mp3');
    const res = await GET(req, {} as never);
    expect(res.status).toBe(400);
  });

  it('returns 403 for forbidden path', async () => {
    vi.mocked(StorageService.extractObjectPath).mockReturnValue('secrets/passwords.txt');
    const req = new NextRequest('http://localhost/api/v1/audio?url=https://storage.googleapis.com/bucket/secrets/passwords.txt');
    const res = await GET(req, {} as never);
    expect(res.status).toBe(403);
  });

  it('redirects to signed URL for valid audio path', async () => {
    vi.mocked(StorageService.extractObjectPath).mockReturnValue('audio/user-1/recording.m4a');
    vi.mocked(StorageService.getSignedUrl).mockResolvedValue('https://storage.googleapis.com/bucket/audio/user-1/recording.m4a?X-Goog-Signature=abc');
    const req = new NextRequest('http://localhost/api/v1/audio?url=https://storage.googleapis.com/bucket/audio/user-1/recording.m4a');
    const res = await GET(req, {} as never);
    expect(res.status).toBe(302);
  });

  it('returns 404 for reply audio when parent prompt does not exist', async () => {
    vi.mocked(StorageService.extractObjectPath).mockReturnValue('replies/p-1/user-1_123.m4a');
    mockPromptDocGet.mockResolvedValue({ exists: false });
    const req = new NextRequest('http://localhost/api/v1/audio?url=https://storage.googleapis.com/bucket/replies/p-1/user-1_123.m4a');
    const res = await GET(req, {} as never);
    expect(res.status).toBe(404);
  });
});
