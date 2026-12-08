// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
  APP_CONFIG: { BASE_URL: 'https://voxpop.app', NAME: 'Vox Pop' },
}));

import { GET } from './route';

/**
 * The document is per-origin now: in AT Proto OAuth the client id *is* this
 * URL, so the same route serves two different clients depending on `Host`
 * (`specs/admin-dashboard.md` § 4).
 */
const req = (host = 'voxpop.app') =>
  new NextRequest('https://voxpop.app/api/v1/atproto/client-metadata.json', {
    headers: { host },
  });

describe('GET /api/v1/atproto/client-metadata.json', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
  });

  it('returns AT Proto client metadata', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.client_name).toBe('Vox Pop');
    expect(data.dpop_bound_access_tokens).toBe(true);
    expect(res.headers.get('cache-control')).toContain('public');
  });

  it('registers both the browser and mobile redirect URIs, browser first', async () => {
    // This document is what the PDS validates the authorization request
    // against, so a redirect URI missing here fails the whole flow at consent
    // time — and order matters because `client.authorize()` falls back to
    // `redirect_uris[0]` whenever no explicit URI is passed.
    const data = await (await GET(req())).json();

    expect(data.redirect_uris).toEqual([
      'https://voxpop.app/api/v1/atproto/callback',
      'https://voxpop.app/api/v1/atproto/callback/mobile',
    ]);
  });

  it('uses the hosted metadata URL as client_id off loopback', async () => {
    const data = await (await GET(req())).json();

    expect(data.client_id).toBe('https://voxpop.app/api/v1/atproto/client-metadata.json');
  });

  it('ignores Host while ADMIN_HOST is unset', async () => {
    // The interim: one origin, and a spoofed Host header must not be able to
    // conjure a second OAuth client out of it.
    const data = await (await GET(req('admin.voxpop.audio'))).json();

    expect(data.client_id).toBe('https://voxpop.app/api/v1/atproto/client-metadata.json');
  });

  it('describes a distinct client on the admin host', async () => {
    vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');

    const data = await (await GET(req('admin.voxpop.audio'))).json();

    expect(data.client_id).toBe(
      'https://admin.voxpop.audio/api/v1/atproto/client-metadata.json',
    );
    expect(data.redirect_uris).toEqual([
      'https://admin.voxpop.audio/api/v1/atproto/callback',
      'https://admin.voxpop.audio/api/v1/atproto/callback/mobile',
    ]);
    // Named on the consent screen so the operator can see which client they
    // are granting — the dashboard and the console must not look alike there.
    expect(data.client_name).toBe('Vox Pop Admin');
  });

  it('still serves the dashboard client on the inbox host after the split', async () => {
    vi.stubEnv('ADMIN_HOST', 'admin.voxpop.audio');

    const data = await (await GET(req('voxpop.app'))).json();

    expect(data.client_id).toBe('https://voxpop.app/api/v1/atproto/client-metadata.json');
    expect(data.client_name).toBe('Vox Pop');
  });

  it('varies on Host, since the body now depends on it', async () => {
    const res = await GET(req());

    expect(res.headers.get('vary')).toBe('Host');
  });
});
