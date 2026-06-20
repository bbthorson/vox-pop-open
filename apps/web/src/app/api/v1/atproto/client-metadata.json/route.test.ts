import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/web-api/config/app', () => ({
  APP_CONFIG: { BASE_URL: 'https://voxpop.app', NAME: 'VoxPop' },
}));

import { GET } from './route';

describe('GET /api/v1/atproto/client-metadata.json', () => {
  it('returns AT Proto client metadata', async () => {
    const req = new NextRequest('http://localhost/api/v1/atproto/client-metadata.json');
    const res = await (GET as any)(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.client_name).toBe('VoxPop');
    expect(data.dpop_bound_access_tokens).toBe(true);
    expect(res.headers.get('cache-control')).toContain('public');
  });
});
