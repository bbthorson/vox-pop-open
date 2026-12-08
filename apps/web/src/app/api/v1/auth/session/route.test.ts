// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * `/api/v1/auth/session` is DELETE-only — see the route docblock. Session
 * creation happens in the AT Protocol callback, not here.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@vox-pop/bff-client/constants', () => ({
  SESSION_COOKIE_NAME: '__session',
  REFRESH_COOKIE_NAME: 'vp_refresh',
}));
vi.mock('@/lib/auth/server-login', () => ({
  revokeServerSession: vi.fn().mockResolvedValue(undefined),
  clearLoginCookies: vi.fn((res) => {
    res.cookies.delete('__session');
    res.cookies.delete('vp_refresh');
    return res;
  }),
}));
vi.mock('@vox-pop/bff-client/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

import { verifyOrigin } from '@vox-pop/bff-client/security';
import { clearLoginCookies, revokeServerSession } from '@/lib/auth/server-login';
import { NextResponse } from 'next/server';
import * as route from './route';

function deleteRequest(cookies?: Record<string, string>): NextRequest {
  const req = new NextRequest('http://localhost/api/v1/auth/session', {
    method: 'DELETE',
    headers: { origin: 'http://localhost' },
  });
  for (const [name, value] of Object.entries(cookies ?? {})) {
    req.cookies.set(name, value);
  }
  return req;
}

describe('DELETE /api/v1/auth/session', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does not expose a POST handler', () => {
    // Session creation moved into the AT Protocol callback and middleware.
    // A lingering POST would be a second, unguarded way to mint cookies.
    expect('POST' in route).toBe(false);
  });

  it('returns CSRF error when origin is invalid', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(
      NextResponse.json({ status: 'error', message: 'Invalid Origin' }, { status: 403 }),
    );
    const res = await route.DELETE(deleteRequest(), { params: Promise.resolve({}) });
    expect(res.status).toBe(403);
    expect(revokeServerSession).not.toHaveBeenCalled();
  });

  it('revokes the refresh token server-side, then clears the cookies', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(null);
    const res = await route.DELETE(deleteRequest({ vp_refresh: 'vpr_abc' }), { params: Promise.resolve({}) });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, data: null });
    // Without this, "sign out" would only forget the session in this browser
    // while the server-side family stayed valid for its full 5 days.
    expect(revokeServerSession).toHaveBeenCalledWith('vpr_abc');
    expect(clearLoginCookies).toHaveBeenCalled();
  });

  it('still clears cookies when no refresh cookie is present', async () => {
    vi.mocked(verifyOrigin).mockReturnValue(null);
    const res = await route.DELETE(deleteRequest(), { params: Promise.resolve({}) });

    expect(res.status).toBe(200);
    expect(revokeServerSession).not.toHaveBeenCalled();
    expect(clearLoginCookies).toHaveBeenCalled();
  });
});
