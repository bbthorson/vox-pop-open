import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@/lib/api/session-management', () => ({
  ensureSessionCookie: vi.fn(),
}));
vi.mock('@/lib/constants', () => ({
  SESSION_COOKIE_NAME: '__session',
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

import { verifyOrigin } from '@/lib/api/security';
import { ensureSessionCookie } from '@/lib/api/session-management';
import { NextResponse } from 'next/server';
import { POST, DELETE } from './route';

describe('POST /api/v1/auth/session', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns CSRF error when origin is invalid', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(
      NextResponse.json({ status: 'error', message: 'Invalid Origin' }, { status: 403 }),
    );
    const req = new NextRequest('http://localhost/api/v1/auth/session', { method: 'POST' });
    const res = await POST(req, {} as never);
    expect(res.status).toBe(403);
  });

  it('creates session cookie on success', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(null);
    vi.mocked(ensureSessionCookie).mockResolvedValue(
      NextResponse.json({ status: 'success' }),
    );
    const req = new NextRequest('http://localhost/api/v1/auth/session', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', origin: 'http://localhost' },
    });
    const res = await POST(req, {} as never);
    expect(res.status).toBe(200);
    expect(ensureSessionCookie).toHaveBeenCalled();
  });
});

describe('DELETE /api/v1/auth/session', () => {
  beforeEach(() => vi.clearAllMocks());

  it('clears session cookie', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(null);
    const req = new NextRequest('http://localhost/api/v1/auth/session', {
      method: 'DELETE',
      headers: { origin: 'http://localhost' },
    });
    const res = await DELETE(req, {} as never);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ status: 'success' });
  });
});
