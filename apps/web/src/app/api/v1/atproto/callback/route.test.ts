import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/config/app', () => ({
  APP_CONFIG: { BASE_URL: 'https://voxpop.app' },
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));

const mockCallback = vi.fn();
const mockUpdate = vi.fn();

vi.mock('@/lib/atproto/client', () => ({
  getAtprotoOAuthClient: () => ({
    callback: mockCallback,
  }),
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        update: mockUpdate,
      })),
    })),
  }),
}));

import { GET } from './route';

describe('GET /api/v1/atproto/callback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('redirects to error when state is missing', async () => {
    mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state: null });
    const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=abc');
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('atproto=error');
  });

  it('stores bluesky identity and redirects on success', async () => {
    const statePayload = Buffer.from(JSON.stringify({ uid: 'user-1', handle: 'brad.bsky.social' })).toString('base64url');
    mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state: statePayload });
    mockUpdate.mockResolvedValue(undefined);

    const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${statePayload}`);
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('atproto=connected');
    expect(mockUpdate).toHaveBeenCalledWith({
      bluesky: { handle: 'brad.bsky.social', did: 'did:plc:abc' },
    });
  });

  it('redirects to error on OAuth failure', async () => {
    mockCallback.mockRejectedValue(new Error('OAuth flow failed'));
    const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=bad');
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('atproto=error');
  });
});
