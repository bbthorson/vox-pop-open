import { GET } from './route';
import { NextRequest } from 'next/server';
import { getAdminStorage } from '@/lib/firebase/admin';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';

// Mock dependencies
vi.mock('@/lib/firebase/admin', () => ({
  getAdminStorage: vi.fn(),
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
  },
}));

vi.mock('path', () => ({
  default: {
    join: vi.fn((...args) => args.join('/')),
  },
}));

describe('GET /api/admin/fix-cors', () => {
  const mockSetCorsConfiguration = vi.fn();
  const mockBucket = {
    name: 'test-bucket',
    setCorsConfiguration: mockSetCorsConfiguration,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_SETUP_KEY = 'vox-pop-admin-setup'; // Set expected env var for tests
    vi.mocked(getAdminStorage).mockReturnValue({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bucket: () => mockBucket as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
  });

  it('should return 401 if key is invalid', async () => {
    const req = new NextRequest('http://localhost/api/admin/fix-cors?key=wrong');
    const res = await GET(req);
    const json = await res.json();

    expect(res.status).toBe(401);
    expect(json.success).toBe(false);
  });

  it('should apply default CORS config if cors.json is missing and key is valid', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const req = new NextRequest('http://localhost/api/admin/fix-cors?key=vox-pop-admin-setup');

    const res = await GET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.message).toContain('test-bucket');
    expect(mockSetCorsConfiguration).toHaveBeenCalledWith([
      {
        origin: ["*"],
        method: ["GET"],
        maxAgeSeconds: 3600,
        responseHeader: ["Content-Type", "Access-Control-Allow-Origin"]
      }
    ]);
  });

  it('should apply cors.json config if file exists', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const mockCorsJson = JSON.stringify([{ origin: ["http://example.com"] }]);
    vi.mocked(fs.readFileSync).mockReturnValue(mockCorsJson);
    const req = new NextRequest('http://localhost/api/admin/fix-cors?key=vox-pop-admin-setup');

    const res = await GET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mockSetCorsConfiguration).toHaveBeenCalledWith([{ origin: ["http://example.com"] }]);
  });
});
