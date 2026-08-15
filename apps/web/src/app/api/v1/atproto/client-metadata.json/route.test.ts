import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
  APP_CONFIG: { BASE_URL: 'https://voxpop.app', NAME: 'VoxPop' },
}));

import { GET } from './route';

describe('GET /api/v1/atproto/client-metadata.json', () => {
  it('returns AT Proto client metadata', async () => {
    // `GET()` takes no arguments — the metadata is built purely from
    // APP_CONFIG. The previous `(GET as any)(req)` fed it a NextRequest it
    // never reads, and the cast existed only to suppress the arity error.
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.client_name).toBe('VoxPop');
    expect(data.dpop_bound_access_tokens).toBe(true);
    expect(res.headers.get('cache-control')).toContain('public');
  });

  it('registers both the browser and mobile redirect URIs, browser first', async () => {
    // This document is what the PDS validates the authorization request
    // against, so a redirect URI missing here fails the whole flow at consent
    // time — and order matters because `client.authorize()` falls back to
    // `redirect_uris[0]` whenever no explicit URI is passed.
    const data = await (await GET()).json();

    expect(data.redirect_uris).toEqual([
      'https://voxpop.app/api/v1/atproto/callback',
      'https://voxpop.app/api/v1/atproto/callback/mobile',
    ]);
  });

  it('uses the hosted metadata URL as client_id off loopback', async () => {
    const data = await (await GET()).json();

    expect(data.client_id).toBe('https://voxpop.app/api/v1/atproto/client-metadata.json');
  });
});
