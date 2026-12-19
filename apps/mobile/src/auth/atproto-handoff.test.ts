import { describe, it, expect, vi } from 'vitest';
import {
    callbackErrorMessage,
    encodeVerifier,
    normalizeHandle,
    parseCallbackUrl,
    parseTypeahead,
    searchHandles,
} from './atproto-handoff';

describe('encodeVerifier', () => {
    it('hex-encodes bytes with zero padding', () => {
        expect(encodeVerifier(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff');
    });

    it('produces 64 chars from 32 bytes — over the 32-char floor both servers enforce', () => {
        const verifier = encodeVerifier(new Uint8Array(32).fill(7));
        expect(verifier).toHaveLength(64);
        expect(verifier.length).toBeGreaterThanOrEqual(32);
    });

    it('is URL-safe', () => {
        const verifier = encodeVerifier(new Uint8Array([200, 100, 0, 255, 1]));
        expect(verifier).toBe(encodeURIComponent(verifier));
    });
});

describe('parseCallbackUrl', () => {
    it('extracts the code', () => {
        expect(parseCallbackUrl('voxpop://auth/callback?code=abc123')).toEqual({
            status: 'ok',
            code: 'abc123',
        });
    });

    it('percent-decodes the code', () => {
        // Codes are base64url so they never need escaping in practice, but the
        // server percent-encodes on the way out; don't hand back a mangled one.
        expect(parseCallbackUrl('voxpop://auth/callback?code=a%2Bb%3Dc')).toEqual({
            status: 'ok',
            code: 'a+b=c',
        });
    });

    it('surfaces an error param as the reason', () => {
        expect(parseCallbackUrl('voxpop://auth/callback?error=missing_verifier')).toEqual({
            status: 'error',
            reason: 'missing_verifier',
        });
    });

    it('prefers error over a code sent alongside it', () => {
        // apps/web never sends both, but a code arriving with an error is not a
        // credential worth spending.
        expect(parseCallbackUrl('voxpop://auth/callback?error=signin_failed&code=abc')).toEqual({
            status: 'error',
            reason: 'signin_failed',
        });
    });

    it('errors when there is no query string at all', () => {
        expect(parseCallbackUrl('voxpop://auth/callback')).toEqual({
            status: 'error',
            reason: 'missing_params',
        });
    });

    it('errors when the query carries neither code nor error', () => {
        expect(parseCallbackUrl('voxpop://auth/callback?state=xyz')).toEqual({
            status: 'error',
            reason: 'missing_code',
        });
    });

    it('ignores a trailing fragment', () => {
        expect(parseCallbackUrl('voxpop://auth/callback?code=abc#_=_')).toEqual({
            status: 'ok',
            code: 'abc',
        });
    });

    it('skips a malformed percent-escape instead of throwing', () => {
        // `decodeURIComponent('%ZZ')` throws — one bad param must not take down
        // the whole callback.
        expect(parseCallbackUrl('voxpop://auth/callback?junk=%ZZ&code=abc')).toEqual({
            status: 'ok',
            code: 'abc',
        });
    });
});

describe('normalizeHandle', () => {
    it.each([
        ['  brad.bsky.social  ', 'brad.bsky.social'],
        ['@brad.bsky.social', 'brad.bsky.social'],
        ['at://brad.bsky.social', 'brad.bsky.social'],
        ['BRAD.BSKY.SOCIAL', 'brad.bsky.social'],
        ['@BRAD.Bsky.Social ', 'brad.bsky.social'],
    ])('normalizes %j → %j', (input, expected) => {
        expect(normalizeHandle(input)).toBe(expected);
    });
});

describe('callbackErrorMessage', () => {
    it('names the reason, so a failure on the device is diagnosable', () => {
        expect(callbackErrorMessage('invalid_session')).toContain('(invalid_session)');
        expect(callbackErrorMessage('upstream_503')).toBe(
            'Bluesky sign-in did not complete. Please try again. (upstream_503)',
        );
    });

    it('does not suggest retrying what a retry cannot fix', () => {
        expect(callbackErrorMessage('account_disabled')).not.toContain('try again');
    });
});

describe('parseTypeahead', () => {
    it('keeps did, handle, name and an https avatar', () => {
        expect(
            parseTypeahead({
                actors: [
                    { did: 'did:plc:a', handle: 'a.bsky.social', displayName: 'A', avatar: 'https://cdn.bsky.app/a' },
                    { did: 'did:plc:b', handle: 'b.bsky.social', displayName: '', avatar: 'http://insecure/b' },
                ],
            }),
        ).toEqual([
            { did: 'did:plc:a', handle: 'a.bsky.social', displayName: 'A', avatar: 'https://cdn.bsky.app/a' },
            { did: 'did:plc:b', handle: 'b.bsky.social' },
        ]);
    });

    it('drops malformed actors and invalid handles', () => {
        expect(parseTypeahead({ actors: [{ did: 'did:plc:a' }, null, { did: 'x', handle: 'handle.invalid' }] })).toEqual([]);
        expect(parseTypeahead(null)).toEqual([]);
        expect(parseTypeahead({ actors: 'nope' })).toEqual([]);
    });
});

describe('searchHandles', () => {
    it('skips the lookup under two characters', async () => {
        const fetchMock = vi.fn();
        expect(await searchHandles('@a', { fetch: fetchMock })).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('queries the public AppView with the normalized handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ actors: [{ did: 'did:plc:a', handle: 'alice.bsky.social' }] })),
        );
        const found = await searchHandles(' @Alice', { fetch: fetchMock });
        expect(fetchMock.mock.calls[0][0]).toBe(
            'https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead?q=alice&limit=5',
        );
        expect(found).toEqual([{ did: 'did:plc:a', handle: 'alice.bsky.social' }]);
    });

    it('answers no suggestions rather than throwing', async () => {
        expect(await searchHandles('alice', { fetch: vi.fn().mockRejectedValue(new Error('offline')) })).toEqual([]);
        expect(await searchHandles('alice', { fetch: vi.fn().mockResolvedValue(new Response('', { status: 500 })) })).toEqual([]);
    });
});
