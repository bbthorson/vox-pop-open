import { describe, it, expect, vi, afterEach } from 'vitest';
import { SignJWT } from 'jose';
import { SESSION_JWT_ALG } from '@vox-pop/shared';

/**
 * Tests for the media capability token (`lib/media-token.ts`).
 *
 * Three things are worth asserting here, in descending order of how much damage
 * getting them wrong would do:
 *
 *  1. **A media token and a session token are not interchangeable**, in either
 *     direction, even though they are signed with the same key. That property is
 *     carried entirely by `iss` and `aud`, so it is exactly the kind of thing a
 *     later "tidy up the constants" change breaks silently.
 *  2. Every rejection path returns null rather than throwing, because the caller
 *     turns null into one opaque 404 and a throw would become a 500 that leaks
 *     the difference.
 *  3. The token is scoped and expiring, not a bearer of "some audio".
 */

const { mintMediaToken, verifyMediaToken, mediaDownloadUrl, MEDIA_TOKEN_TTL_SECONDS, MEDIA_TOKEN_ISSUER, MEDIA_TOKEN_AUDIENCE } =
    await import('./media-token.js');
const { mintSessionJwt, verifySessionJwt, activeSigningKey } = await import('./auth/session-jwt.js');

const CLAIMS = { postId: 'r1', uid: 'owner-uid', filename: 'my-show-prompt-alice.mp3', format: 'mp3' as const };

afterEach(() => {
    vi.useRealTimers();
});

describe('mintMediaToken / verifyMediaToken', () => {
    it('round-trips the three claims a download needs', async () => {
        const token = await mintMediaToken(CLAIMS);
        await expect(verifyMediaToken(token)).resolves.toEqual(CLAIMS);
    });

    it('rejects a token whose payload was edited', async () => {
        // Re-encoding the middle segment with a different postId. The signature
        // covers it, so this must fail — the postId is the entire scope.
        const token = await mintMediaToken(CLAIMS);
        const [header, payload, signature] = token.split('.');
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString());
        const tampered = Buffer.from(JSON.stringify({ ...decoded, sub: 'someone-elses-reply' })).toString('base64url');

        await expect(verifyMediaToken(`${header}.${tampered}.${signature}`)).resolves.toBeNull();
    });

    it('rejects garbage without throwing', async () => {
        // Each of these fails at a different point — the header decode, the kid
        // lookup, the signature check. All must come back null, because the
        // route's 404 has to be indistinguishable across them.
        for (const bad of ['', 'not-a-jwt', 'a.b.c', 'eyJhbGciOiJFZERTQSJ9.e30.']) {
            await expect(verifyMediaToken(bad)).resolves.toBeNull();
        }
    });

    it('expires after the stated TTL', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-08-17T12:00:00.000Z'));
        const token = await mintMediaToken(CLAIMS);

        // Still good one second before the deadline...
        vi.setSystemTime(new Date(Date.now() + (MEDIA_TOKEN_TTL_SECONDS - 1) * 1000));
        await expect(verifyMediaToken(token)).resolves.toEqual(CLAIMS);

        // ...and dead a minute past it. (`jose` allows no clock skew by default,
        // but the boundary second itself is not worth pinning.)
        vi.setSystemTime(new Date(Date.now() + 61 * 1000));
        await expect(verifyMediaToken(token)).resolves.toBeNull();
    });

    it('rejects a token missing any of our own claims', async () => {
        // `jwtVerify` validates the registered claims and says nothing about
        // `uid`/`filename`, so a signed-but-incomplete token is a real shape and
        // must not reach the route as a partial object.
        const { kid, privateKey } = await activeSigningKey();
        const signed = async (payload: Record<string, unknown>) =>
            new SignJWT(payload)
                .setProtectedHeader({ alg: SESSION_JWT_ALG, kid, typ: 'JWT' })
                .setSubject('r1')
                .setIssuer(MEDIA_TOKEN_ISSUER)
                .setAudience(MEDIA_TOKEN_AUDIENCE)
                .setIssuedAt()
                .setExpirationTime('5m')
                .sign(privateKey);

        await expect(verifyMediaToken(await signed({ filename: 'x.mp3' }))).resolves.toBeNull();
        await expect(verifyMediaToken(await signed({ uid: 'owner-uid' }))).resolves.toBeNull();
        await expect(verifyMediaToken(await signed({ uid: '', filename: 'x.mp3' }))).resolves.toBeNull();
    });
    it('round-trips an original-format token', async () => {
        const claims = { ...CLAIMS, filename: 'my-show-prompt-alice.webm', format: 'original' as const };
        await expect(verifyMediaToken(await mintMediaToken(claims))).resolves.toEqual(claims);
    });

    it('reads a token minted before `format` existed as mp3', async () => {
        // Tokens live five minutes, so some minted by the previous deploy are
        // still in flight when this one ships. Every one of them was an mp3
        // token, and rejecting them would fail downloads already in progress.
        const { kid, privateKey } = await activeSigningKey();
        const legacy = await new SignJWT({ uid: 'owner-uid', filename: 'x.mp3' })
            .setProtectedHeader({ alg: SESSION_JWT_ALG, kid, typ: 'JWT' })
            .setSubject('r1')
            .setIssuer(MEDIA_TOKEN_ISSUER)
            .setAudience(MEDIA_TOKEN_AUDIENCE)
            .setIssuedAt()
            .setExpirationTime('5m')
            .sign(privateKey);
        await expect(verifyMediaToken(legacy)).resolves.toEqual({
            postId: 'r1',
            uid: 'owner-uid',
            filename: 'x.mp3',
            format: 'mp3',
        });
    });

    it('rejects a format this code never mints', async () => {
        const { kid, privateKey } = await activeSigningKey();
        const odd = await new SignJWT({ uid: 'owner-uid', filename: 'x.mp3', format: 'flac' })
            .setProtectedHeader({ alg: SESSION_JWT_ALG, kid, typ: 'JWT' })
            .setSubject('r1')
            .setIssuer(MEDIA_TOKEN_ISSUER)
            .setAudience(MEDIA_TOKEN_AUDIENCE)
            .setIssuedAt()
            .setExpirationTime('5m')
            .sign(privateKey);
        await expect(verifyMediaToken(odd)).resolves.toBeNull();
    });
});

describe('media tokens and session tokens are not interchangeable', () => {
    it('will not accept a session JWT as a media token', async () => {
        // Same signing key, same algorithm, same service. Only `iss` and `aud`
        // separate them — so this is the assertion that keeps a stolen session
        // cookie from being replayed as an audio capability.
        const { token } = await mintSessionJwt('owner-uid');
        await expect(verifyMediaToken(token)).resolves.toBeNull();
    });

    it('will not accept a media token as a session JWT', async () => {
        // The direction that actually matters: a media token is handed out in a
        // URL, so it ends up in browser history, proxy logs, and screenshots. It
        // must never be usable to authenticate.
        const token = await mintMediaToken(CLAIMS);
        await expect(verifySessionJwt(token)).rejects.toThrow();
    });

    it('keeps the media audience out of the session audience table', async () => {
        // `verifySessionJwt` accepts EVERY audience in `SESSION_AUDIENCES`, so
        // adding this one there would silently collapse the separation the two
        // tests above assert. Guarding the table itself, not just the behaviour.
        const { SESSION_AUDIENCES, ALL_SESSION_AUDIENCES } = await import('@vox-pop/shared');
        expect(Object.values(SESSION_AUDIENCES)).not.toContain(MEDIA_TOKEN_AUDIENCE);
        expect(ALL_SESSION_AUDIENCES).not.toContain(MEDIA_TOKEN_AUDIENCE);
    });
});

describe('mediaDownloadUrl', () => {
    /** Minimal stand-in for the bits of the Hono context this reads. */
    const ctx = (url: string, headers: Record<string, string> = {}) =>
        ({
            req: { url, header: (name: string) => headers[name.toLowerCase()] },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        }) as any;

    it('builds the URL on the origin the request arrived at', async () => {
        expect(mediaDownloadUrl(ctx('http://localhost:8091/api/v1/replies/r1/download'), 'tok')).toBe(
            'http://localhost:8091/api/v1/media/tok',
        );
    });

    it('honours X-Forwarded-Proto, because Cloud Run forwards plain HTTP', async () => {
        // Without this, every production download URL would come out `http://`
        // on a service only reachable over TLS.
        const c = ctx('http://api.voxpop.audio/api/v1/replies/r1/download', { 'x-forwarded-proto': 'https' });
        expect(mediaDownloadUrl(c, 'tok')).toBe('https://api.voxpop.audio/api/v1/media/tok');
    });

    it('takes the first entry of a multi-hop X-Forwarded-Proto', async () => {
        const c = ctx('http://api.voxpop.audio/x', { 'x-forwarded-proto': 'https, http' });
        expect(mediaDownloadUrl(c, 'tok')).toBe('https://api.voxpop.audio/api/v1/media/tok');
    });

    it('produces a URL a client can actually round-trip', async () => {
        // The end-to-end shape: mint, compose, parse back out, verify. This is
        // what both consumers do, and it catches an encoding mismatch between the
        // two halves that neither side's own test would see.
        const token = await mintMediaToken(CLAIMS);
        const url = mediaDownloadUrl(ctx('https://api.voxpop.audio/api/v1/replies/r1/download'), token);
        const path = new URL(url).pathname;

        await expect(verifyMediaToken(decodeURIComponent(path.slice('/api/v1/media/'.length)))).resolves.toEqual(CLAIMS);
    });
});
