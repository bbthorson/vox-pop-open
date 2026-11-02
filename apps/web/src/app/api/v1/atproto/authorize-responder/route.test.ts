import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

/**
 * `POST /api/v1/atproto/authorize-responder`: a form POST from the capture
 * surface that answers with a redirect, either to the replier's PDS or back to
 * the prompt page with `#atproto_error=`.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://inbox.voxpop.audio', PUBLIC_BASE_URL: 'https://voxpop.audio' },
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

const mockAuthorize = vi.fn();
const clientBases: (string | undefined)[] = [];
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: (base?: string) => {
        clientBases.push(base);
        return { authorize: mockAuthorize };
    },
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

function capturedState(): Record<string, unknown> {
    const [, options] = mockAuthorize.mock.calls[0];
    return JSON.parse(Buffer.from((options as { state: string }).state, 'base64url').toString());
}

describe('POST /api/v1/atproto/authorize-responder', () => {
    beforeEach(() => {
        clientBases.length = 0;
        vi.mocked(rateLimit).mockResolvedValue(null);
        mockAuthorize.mockResolvedValue(new URL('https://bsky.social/oauth/authorize?x=1'));
    });

    it('303s to the PDS, carrying mode, verifier and returnTo in the appState', async () => {
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }));

        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('https://bsky.social/oauth/authorize?x=1');
        expect(capturedState()).toEqual({
            mode: 'login-responder',
            handle: 'r.bsky.social',
            verifier: VERIFIER,
            returnTo: RETURN_TO,
        });
        // The registered callback, whatever origin posted the form.
        expect(clientBases).toEqual(['https://inbox.voxpop.audio']);
        // Identity only: nothing is asked of the replier's account.
        expect(mockAuthorize.mock.calls[0][1]).toMatchObject({ scope: 'atproto' });
    });

    it.each([
        ['an absolute URL', 'https://evil.example/x'],
        ['a protocol-relative URL', '//evil.example/x'],
        ['a non-prompt path', '/settings'],
        ['a query other than pending', '/@creator/abc?next=https://evil.example'],
    ])('refuses %s as returnTo, and goes back to the capture surface root', async (_, returnTo) => {
        const res = await POST(formRequest({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo }));

        expect(mockAuthorize).not.toHaveBeenCalled();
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
        mockAuthorize.mockRejectedValue(new Error('Failed to resolve identity: nobody.example'));
        const res = await POST(formRequest({ handle: 'nobody.example', verifier: VERIFIER, returnTo: RETURN_TO }));
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=handle_not_found`);
    });
});
