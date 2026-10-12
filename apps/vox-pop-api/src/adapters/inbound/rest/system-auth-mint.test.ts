import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the credential-issuing endpoints at `/api/v1/system/auth/*`.
 *
 * All of them are system-auth-gated and take a uid or a bare token outright,
 * so the 401 cases are load-bearing: any of these reachable by an end user is
 * a sign-in-as-anyone hole.
 *
 * `POST /mint-session-cookie` used to be tested here. It is gone — identity
 * phase 2 replaced the Firebase session cookie with a JWT the BFF signs
 * itself, so there is no `createSessionCookie` call left to cover.
 */


// The disabled-account check `issueSession` makes before every mint. Stubbed to
// "not disabled"; the refusal itself is covered below.
vi.mock('../../outbound/postgres/user-auth.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-auth.js')>()),
    isUserDisabled: vi.fn(async () => false),
}));

vi.mock('../../outbound/postgres/refresh-tokens.js', () => ({
    createRefreshToken: vi.fn(),
    rotateRefreshToken: vi.fn(),
    revokeRefreshTokenFamily: vi.fn(),
    isRefreshToken: (t: string) => t.startsWith('vpr_'),
}));

// Partial mock: only the DID lookup is stubbed. Everything else in the profile
// read surface stays real, so a rename here fails loudly rather than silently
// resolving to `undefined`.
vi.mock('../../outbound/postgres/user-profile-read.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../outbound/postgres/user-profile-read.js')>();
    return { ...actual, getLinkedDid: vi.fn() };
});

process.env.LOG_LEVEL = 'silent';
// 32-char token — meets the minimum length requirement enforced by system-auth
// middleware (L1 security hardening). Tests that verify auth rejection use a
// different or missing bearer, not a short configured token.
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');
const { createRefreshToken, rotateRefreshToken, revokeRefreshTokenFamily } = await import(
    '../../outbound/postgres/refresh-tokens.js'
);
const { verifySessionJwt } = await import('../../../lib/auth/session-jwt.js');
const { getLinkedDid } = await import('../../outbound/postgres/user-profile-read.js');
const { isUserDisabled } = await import('../../outbound/postgres/user-auth.js');

const withSystemAuth = (extra: Record<string, string> = {}) => ({
    authorization: 'Bearer test-system-token-abcdef-1234567',
    'content-type': 'application/json',
    ...extra,
});

/**
 * `POST /session` — the credential pair that replaced the Firebase session
 * cookie (identity phase 2).
 */
describe('POST /api/v1/system/auth/session', () => {
    const refreshExpiry = new Date('2026-08-13T00:00:00.000Z');

    beforeEach(() => {
        vi.mocked(getLinkedDid).mockReset();
        vi.mocked(getLinkedDid).mockResolvedValue(null);
        vi.mocked(createRefreshToken).mockReset();
        vi.mocked(createRefreshToken).mockResolvedValue({
            token: 'vpr_fresh',
            expiresAt: refreshExpiry,
            familyId: 'fam-1',
            audience: 'creator',
        });
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('403s a disabled account with a code, and mints nothing', async () => {
        vi.mocked(isUserDisabled).mockResolvedValueOnce(true);

        const res = await call({ uid: 'u-disabled' });

        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('ACCOUNT_DISABLED');
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('401s without system auth, without minting anything', async () => {
        const res = await call({ uid: 'u-1' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('mints for apps/web and refuses apps/telephony, on their own secrets', async () => {
        // The launch audit's blocker 1, in two requests.
        //
        // Before the caller split there was one flat `SYSTEM_AUTH_TOKEN` in
        // four Workers, so the secret sitting behind apps/telephony's
        // unauthenticated Twilio webhooks was also a sign-in-as-anyone
        // credential: this exact call returned 200 and a creator session for
        // whatever uid was named. There was no way to give telephony a secret
        // of its own — a distinct value simply did not authenticate anywhere,
        // which is why the fix had to teach the server who was calling before
        // it could narrow what any caller could do.
        const WEB = 'web-secret-abcdefghijklmnopqrstuvwxy';
        const TELEPHONY = 'telephony-secret-abcdefghijklmnopqrs';
        const legacy = process.env.SYSTEM_AUTH_TOKEN;
        delete process.env.SYSTEM_AUTH_TOKEN;
        process.env.SYSTEM_AUTH_TOKEN_WEB = WEB;
        process.env.SYSTEM_AUTH_TOKEN_TELEPHONY = TELEPHONY;

        try {
            const asWeb = await call(
                { uid: 'u-1' },
                { authorization: `Bearer ${WEB}`, 'content-type': 'application/json' },
            );
            expect(asWeb.status).toBe(200);

            const asTelephony = await call(
                { uid: 'u-1' },
                { authorization: `Bearer ${TELEPHONY}`, 'content-type': 'application/json' },
            );
            expect(asTelephony.status).toBe(401);
            expect(createRefreshToken).toHaveBeenCalledTimes(1);
        } finally {
            process.env.SYSTEM_AUTH_TOKEN = legacy;
            delete process.env.SYSTEM_AUTH_TOKEN_WEB;
            delete process.env.SYSTEM_AUTH_TOKEN_TELEPHONY;
        }
    });

    it('401s with a user bearer rather than the system token', async () => {
        const res = await call(
            { uid: 'u-1' },
            { authorization: 'Bearer some-user-token', 'content-type': 'application/json' },
        );

        expect(res.status).toBe(401);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('400s on a missing uid', async () => {
        const res = await call({});

        expect(res.status).toBe(400);
        expect(createRefreshToken).not.toHaveBeenCalled();
    });

    it('issues a verifiable session JWT plus a refresh token', async () => {
        const res = await call({ uid: 'u-1' });

        expect(res.status).toBe(200);
        const { data } = await res.json();

        expect(data.refreshToken).toBe('vpr_fresh');
        expect(data.refreshExpiresAt).toBe(refreshExpiry.toISOString());
        // The family is tagged at creation with both its tier and its client,
        // so a later rotation can be talked into neither a different privilege
        // nor a longer life.
        expect(createRefreshToken).toHaveBeenCalledWith('u-1', 'creator', 'browser');

        // The JWT is not just a string — it round-trips through the verifier
        // this service's own auth middleware uses.
        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({ uid: 'u-1' });
    });

    it('ignores a stale `includeBrowserToken` instead of honouring it', async () => {
        // The flag folded the opaque `vps_` mint into this call until phase 4
        // deleted that credential. Zod strips unknown keys, so an apps/web
        // deploy that predates the removal gets an ordinary session rather than
        // a 400 — and, more to the point, no second credential. Pinned because
        // the alternative reading (the flag still works) is exactly what a
        // stale caller would assume.
        const res = await call({ uid: 'u-1', includeBrowserToken: true });
        const { data } = await res.json();

        expect(res.status).toBe(200);
        expect(data.browserToken).toBeUndefined();
        expect(data.refreshToken).toBe('vpr_fresh');
    });

    describe('audience', () => {
        it('defaults to creator when the caller names no tier', async () => {
            const res = await call({ uid: 'u-1' });
            const { data } = await res.json();

            expect(data.audience).toBe('creator');
            await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
                audience: 'creator',
            });
        });

        it('mints a responder token when asked, with a longer TTL', async () => {
            const res = await call({ uid: 'u-1', audience: 'responder' });
            const { data } = await res.json();

            expect(data.audience).toBe('responder');
            await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
                uid: 'u-1',
                audience: 'responder',
            });

            // 12 hours, not 15 minutes — apps/public has nowhere to put a
            // refresh loop, so the access token has to outlive a sitting.
            const ttlSeconds = (Date.parse(data.accessExpiresAt) - Date.now()) / 1000;
            expect(ttlSeconds).toBeGreaterThan(11 * 60 * 60);
            expect(ttlSeconds).toBeLessThanOrEqual(12 * 60 * 60);
        });

        it('gives a responder NO refresh token, and stores nothing for one', async () => {
            // The tier's whole point: a responder session is a sitting. Nothing
            // to rotate, nothing to store, nothing to revoke — and no renewal
            // path that apps/public would otherwise have to grow.
            const res = await call({ uid: 'u-1', audience: 'responder' });
            const { data } = await res.json();

            expect(data.refreshToken).toBeUndefined();
            expect(data.refreshExpiresAt).toBeUndefined();
            expect(createRefreshToken).not.toHaveBeenCalled();
        });

        it('tags a creator refresh family with its audience', async () => {
            await call({ uid: 'u-1' });
            expect(createRefreshToken).toHaveBeenCalledWith('u-1', 'creator', 'browser');
        });
    });

    describe('client', () => {
        it('defaults to browser, the shorter-lived option', async () => {
            // A caller that forgets should get the conservative answer, not a
            // 30-day family by accident.
            await call({ uid: 'u-1' });
            expect(createRefreshToken).toHaveBeenCalledWith('u-1', 'creator', 'browser');
        });

        it('passes native through for apps/mobile', async () => {
            // Buys a 30-day idle refresh family — parity with the `vps_` token
            // mobile used to carry, since re-signing in there means the whole
            // web-brokered AT Protocol ceremony.
            await call({ uid: 'u-1', client: 'native' });
            expect(createRefreshToken).toHaveBeenCalledWith('u-1', 'creator', 'native');
        });

        it('400s on a client that is not a known kind', async () => {
            // The caller says what it IS; the server decides what that is worth.
            // A free-form value here would be a caller naming its own TTL.
            const res = await call({ uid: 'u-1', client: 'forever' });

            expect(res.status).toBe(400);
            expect(createRefreshToken).not.toHaveBeenCalled();
        });

        it('400s on an audience that is not a known tier', async () => {
            const res = await call({ uid: 'u-1', audience: 'admin' });

            expect(res.status).toBe(400);
            expect(createRefreshToken).not.toHaveBeenCalled();
        });
    });

    describe('the `did` claim', () => {
        /**
         * The claim `requireAdmin()` gates the operator console on, so the only
         * question that matters about it is where the value comes from.
         *
         * It used to come from the request body. That made the DID a *caller
         * assertion* rather than a fact about the uid, and since the only thing
         * standing between a caller and this route is `SYSTEM_AUTH_TOKEN` —
         * one flat secret shared by four Workers — anyone holding it could mint
         * `{ uid: <their own>, did: <an admin's> }` and be an admin. It now
         * comes from the uid's stored Bluesky identity, which the OAuth signin
         * path wrote after a ceremony against the user's PDS.
         */
        it('resolves the DID from the uid, not from the request body', async () => {
            vi.mocked(getLinkedDid).mockResolvedValue('did:plc:really-this-uid');

            const res = await call({ uid: 'u-1', did: 'did:plc:someone-elses-admin' });
            const { data } = await res.json();

            expect(getLinkedDid).toHaveBeenCalledWith('u-1');
            await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
                uid: 'u-1',
                did: 'did:plc:really-this-uid',
            });
        });

        it('sets no claim at all for a uid with no linked identity, whatever the body says', async () => {
            // The phone-OTP door produces exactly this uid shape. A claim here
            // would be an admin escalation reachable with an SMS.
            vi.mocked(getLinkedDid).mockResolvedValue(null);

            const res = await call({ uid: 'u-1', did: 'did:plc:someone-elses-admin' });
            const { data } = await res.json();

            const claims = await verifySessionJwt(data.accessToken);
            expect(claims).toMatchObject({ uid: 'u-1' });
            expect(claims.did).toBeUndefined();
        });

        it('never sets the claim on a responder session, even for a linked uid', async () => {
            // A creator who linked Bluesky and then signed in by SMS must not
            // come back holding the claim that ceremony earned — `admin-auth.ts`
            // treats it as proof of the OAuth door.
            vi.mocked(getLinkedDid).mockResolvedValue('did:plc:linked');

            const res = await call({ uid: 'u-1', audience: 'responder' });
            const { data } = await res.json();

            const claims = await verifySessionJwt(data.accessToken);
            expect(claims.did).toBeUndefined();
            expect(getLinkedDid).not.toHaveBeenCalled();
        });

        it('does not fail the login when the DID lookup throws', async () => {
            // A signed-in user with no admin claim is a degraded session; a
            // failed mint is no session at all. The console 404s either way.
            vi.mocked(getLinkedDid).mockRejectedValue(new Error('neon unavailable'));

            const res = await call({ uid: 'u-1' });
            expect(res.status).toBe(200);
            const { data } = await res.json();
            const claims = await verifySessionJwt(data.accessToken);
            expect(claims.did).toBeUndefined();
        });
    });

    it('carries currentOrg into the JWT as a claim when given', async () => {
        const res = await call({ uid: 'u-1', currentOrg: 'org-7' });
        const { data } = await res.json();

        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
            uid: 'u-1',
            currentOrg: 'org-7',
        });
    });

    it('mints a short-lived JWT — 15 minutes, not the refresh token lifetime', async () => {
        // The TTL is the revocation window: nothing checks a revocation list
        // when the JWT is verified offline. A long-lived one would be
        // un-revokable for its whole life.
        const res = await call({ uid: 'u-1' });
        const { data } = await res.json();

        const ttlSeconds = (Date.parse(data.accessExpiresAt) - Date.now()) / 1000;
        expect(ttlSeconds).toBeGreaterThan(13 * 60);
        expect(ttlSeconds).toBeLessThanOrEqual(15 * 60);
    });
});

/**
 * `POST /session/refresh` — rotation, and the reuse detection that makes
 * rotation worth doing.
 */
describe('POST /api/v1/system/auth/session/refresh', () => {
    beforeEach(() => {
        vi.mocked(rotateRefreshToken).mockReset();
        vi.mocked(getLinkedDid).mockReset();
        vi.mocked(getLinkedDid).mockResolvedValue(null);
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session/refresh', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without spending the token', async () => {
        const res = await call({ refreshToken: 'vpr_x' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('400s on a missing refreshToken', async () => {
        const res = await call({});

        expect(res.status).toBe(400);
        expect(rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('returns a fresh pair on a successful rotation', async () => {
        const nextExpiry = new Date('2026-08-13T00:00:00.000Z');
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
            ok: true,
            uid: 'u-9',
            audience: 'creator',
            next: {
                token: 'vpr_next',
                expiresAt: nextExpiry,
                familyId: 'fam-1',
                audience: 'creator',
            },
        });

        const res = await call({ refreshToken: 'vpr_old' });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.refreshToken).toBe('vpr_next');
        expect(data.refreshExpiresAt).toBe(nextExpiry.toISOString());
        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({ uid: 'u-9' });
    });

    it('renews at the audience the family carries, not one the caller names', async () => {
        // The privilege tier is fixed at login and stored on the record. A
        // responder holding a refresh token must not be able to rotate its way
        // up to a creator access token — which is the whole reason the audience
        // round-trips through the database instead of through the request body.
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
            ok: true,
            uid: 'u-9',
            audience: 'responder',
            next: {
                token: 'vpr_next',
                expiresAt: new Date('2026-09-11T00:00:00.000Z'),
                familyId: 'fam-1',
                audience: 'responder',
            },
        });

        const res = await call({ refreshToken: 'vpr_old', audience: 'creator' });
        const { data } = await res.json();

        expect(data.audience).toBe('responder');
        await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
            uid: 'u-9',
            audience: 'responder',
        });
    });

    describe('the `did` claim', () => {
        const rotatesAs = (audience: 'creator' | 'responder') =>
            vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
                ok: true,
                uid: 'u-9',
                audience,
                next: {
                    token: 'vpr_next',
                    expiresAt: new Date('2026-08-13T00:00:00.000Z'),
                    familyId: 'fam-1',
                    audience,
                },
            });

        it('survives renewal for a creator with a linked DID', async () => {
            // The admin gate reads `did` off the access token. Renewal used to
            // issue with no claims, so an admin was locked out of /admin by the
            // first refresh, 15 minutes after signing in.
            rotatesAs('creator');
            vi.mocked(getLinkedDid).mockResolvedValue('did:plc:admin');

            const { data } = await (await call({ refreshToken: 'vpr_old' })).json();

            expect(getLinkedDid).toHaveBeenCalledWith('u-9');
            await expect(verifySessionJwt(data.accessToken)).resolves.toMatchObject({
                uid: 'u-9',
                did: 'did:plc:admin',
            });
        });

        it('is never put on a renewed responder token', async () => {
            rotatesAs('responder');
            vi.mocked(getLinkedDid).mockResolvedValue('did:plc:linked');

            const { data } = await (await call({ refreshToken: 'vpr_old' })).json();

            const claims = await verifySessionJwt(data.accessToken);
            expect(claims.did).toBeUndefined();
            expect(getLinkedDid).not.toHaveBeenCalled();
        });

        it('renews without it, rather than failing, when the lookup throws', async () => {
            rotatesAs('creator');
            vi.mocked(getLinkedDid).mockRejectedValue(new Error('db down'));

            const res = await call({ refreshToken: 'vpr_old' });

            expect(res.status).toBe(200);
            const claims = await verifySessionJwt((await res.json()).data.accessToken);
            expect(claims.did).toBeUndefined();
        });
    });

    describe('optional browser-session re-mint', () => {
        const rotates = () =>
            vi.mocked(rotateRefreshToken).mockResolvedValueOnce({
                ok: true,
                uid: 'u-9',
                audience: 'creator',
                next: {
                    token: 'vpr_next',
                    expiresAt: new Date('2026-08-13T00:00:00.000Z'),
                    familyId: 'fam-1',
                    audience: 'creator',
                },
            });

        it('returns the rotated pair and nothing else', async () => {
            // A renewal briefly could mint a second credential, for a caller
            // that had lost its browser-token cookie; phase 4 deleted that
            // credential and phase 3 had already removed the condition. A
            // renewal answers with an access token and its successor refresh
            // token — the same shape a login answers with.
            rotates();

            const res = await call({ refreshToken: 'vpr_old' });
            const { data } = await res.json();

            expect(Object.keys(data).sort()).toEqual([
                'accessExpiresAt',
                'accessToken',
                'audience',
                'refreshExpiresAt',
                'refreshToken',
            ]);
        });

        it('ignores a stale `mintBrowserSession` instead of honouring it', async () => {
            // Zod strips unknown keys, so a caller left over from before phase
            // 3 gets a normal 200 with no browser token rather than an error.
            // Pinned because the alternative reading — that the flag still
            // works — is exactly what a stale caller would assume.
            rotates();

            const res = await call({ refreshToken: 'vpr_old', mintBrowserSession: true });
            const { data } = await res.json();

            expect(res.status).toBe(200);
            expect(data.browserToken).toBeUndefined();
        });
    });

    it.each([
        ['unknown', 'REFRESH_UNKNOWN'],
        ['expired', 'REFRESH_EXPIRED'],
        ['reused', 'REFRESH_REUSED'],
    ] as const)('401s with a distinct code when rotation fails: %s', async (reason, code) => {
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason });

        const res = await call({ refreshToken: 'vpr_bad' });

        expect(res.status).toBe(401);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe(code);
    });

    it('issues no session JWT when the refresh is rejected', async () => {
        vi.mocked(rotateRefreshToken).mockResolvedValueOnce({ ok: false, reason: 'reused' });

        const res = await call({ refreshToken: 'vpr_replayed' });
        const body = await res.json();

        expect(body.data).toBeUndefined();
    });
});

/** `POST /session/revoke` — sign-out. */
describe('POST /api/v1/system/auth/session/revoke', () => {
    beforeEach(() => {
        vi.mocked(revokeRefreshTokenFamily).mockReset();
        vi.mocked(revokeRefreshTokenFamily).mockResolvedValue(undefined);
    });

    const call = (body: unknown, headers: Record<string, string> = withSystemAuth()) =>
        app().request('/api/v1/system/auth/session/revoke', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

    it('401s without system auth, without revoking', async () => {
        const res = await call({ refreshToken: 'vpr_x' }, { 'content-type': 'application/json' });

        expect(res.status).toBe(401);
        expect(revokeRefreshTokenFamily).not.toHaveBeenCalled();
    });

    it('revokes the family and returns 200', async () => {
        const res = await call({ refreshToken: 'vpr_x' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(revokeRefreshTokenFamily).toHaveBeenCalledWith('vpr_x');
    });

    it('still returns 200 for a token that was never issued', async () => {
        // Sign-out must not fail, and a distinguishable 404 would let a caller
        // probe which tokens exist.
        const res = await call({ refreshToken: 'vpr_never_existed' });

        expect(res.status).toBe(200);
    });
});
