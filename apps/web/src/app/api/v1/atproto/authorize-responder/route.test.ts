// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { fakeBff, fakePds, PDS_AUTHORIZE_URL } from '@/test/atproto-flow';

/**
 * `POST /api/v1/atproto/authorize-responder`: a form POST from the capture
 * surface that answers with a redirect, either to the replier's PDS or back to
 * the prompt page with `#atproto_error=`. Runs on the real
 * `@bbthorson/atproto-cf-auth`; the callback's half is in
 * `../callback/route.test.ts`.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://inbox.voxpop.audio', PUBLIC_BASE_URL: 'https://voxpop.audio', NAME: 'VoxPop' },
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

import { rateLimit } from '@vox-pop/bff-client/rate-limit';
import { POST } from './route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';
const RETURN_TO = '/@creator/3mi5a5dynk2n3?pending=pend_abc';

function formRequest(fields: Record<string, string>): NextRequest {
    return new NextRequest('http://localhost/api/v1/atproto/authorize-responder', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
    });
}

describe('POST /api/v1/atproto/authorize-responder', () => {
    let pds: ReturnType<typeof fakePds>;
    beforeEach(() => {
        vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
        vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
        vi.mocked(rateLimit).mockResolvedValue(null);
        pds = fakePds();
        fakeBff();
    });

    it('303s to the PDS, keeping mode, verifier and returnTo in the flow, server-side', async () => {
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }));

        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(PDS_AUTHORIZE_URL);
        const options = pds.authorize.mock.calls[0]?.[1] as { state: string; scope: string; redirect_uri: string };
        expect(JSON.parse(options.state)).toMatchObject({
            c: { mode: 'login-responder', verifier: VERIFIER, returnTo: RETURN_TO },
        });
        // Unbound: the verifier is this flow's binding, so no nonce in the flow
        // and no cookie on the response.
        expect(JSON.parse(options.state)).not.toHaveProperty('n');
        expect(res.headers.getSetCookie()).toEqual([]);
        // The registered callback, whatever origin posted the form.
        expect(options.redirect_uri).toBe('https://inbox.voxpop.audio/api/v1/atproto/callback');
        // Identity only: nothing is asked of the replier's account.
        expect(options.scope).toBe('atproto');
    });

    it.each([
        ['an absolute URL', 'https://evil.example/x'],
        ['a protocol-relative URL', '//evil.example/x'],
        ['a non-prompt path', '/settings'],
        ['a query other than pending', '/@creator/abc?next=https://evil.example'],
    ])('refuses %s as returnTo, and goes back to the capture surface root', async (_, returnTo) => {
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo }));

        expect(pds.authorize).not.toHaveBeenCalled();
        expect(res.headers.get('location')).toBe('https://voxpop.audio/#atproto_error=invalid_request');
    });

    it('refuses a verifier too short to be unguessable', async () => {
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: 'short', returnTo: RETURN_TO }));
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=invalid_request`);
    });

    it('sends a rate-limited replier back with a reason, not a JSON 429', async () => {
        vi.mocked(rateLimit).mockResolvedValue(NextResponse.json({}, { status: 429 }));
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }));
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=rate_limited`);
    });

    it('names an unresolvable handle', async () => {
        pds.authorize.mockRejectedValue(new Error('Failed to resolve identity: nobody.example'));
        const res = await POST(formRequest({ handle: 'nobody.example', verifier: VERIFIER, returnTo: RETURN_TO }));
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=handle_not_found`);
    });

    it('sends an upstream failure back as authorize_failed', async () => {
        pds.authorize.mockRejectedValue(new Error('PAR failed: 503'));
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }));
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=authorize_failed`);
    });
});
