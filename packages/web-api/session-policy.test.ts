// @vitest-environment node
//
// Signs real JWTs so the expiry arithmetic is exercised rather than mocked;
// jsdom's `Uint8Array` breaks jose's signing path (see the same note in
// `session-verifier.test.ts`).

import { describe, it, expect } from 'vitest';
import { SignJWT, generateKeyPair } from 'jose';
import { decideSession, hasAnyLoginCookie, secondsUntilExpiry } from './session-policy';

const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });

/** A session JWT expiring `secondsFromNow` from now. Signature is never checked. */
async function jwt(secondsFromNow: number): Promise<string> {
    return new SignJWT({})
        .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
        .setSubject('uid-1')
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + secondsFromNow)
        .sign(privateKey);
}

const LIVE = 900; // full 15-minute life
const NEAR = 120; // inside the 5-minute refresh threshold
const DEAD = -60;

describe('secondsUntilExpiry', () => {
    it('reads a numeric exp', async () => {
        const remaining = secondsUntilExpiry(await jwt(LIVE));
        expect(remaining).toBeGreaterThan(LIVE - 5);
        expect(remaining).toBeLessThanOrEqual(LIVE);
    });

    it('returns null for anything it cannot decode', () => {
        expect(secondsUntilExpiry('not-a-jwt')).toBeNull();
        expect(secondsUntilExpiry('')).toBeNull();
    });
});

describe('decideSession', () => {
    it('passes a comfortably live session', async () => {
        expect(
            decideSession({
                sessionJwt: await jwt(LIVE),
                refreshToken: 'vpr_live',
                browserToken: 'vps_live',
            }),
        ).toEqual({ action: 'pass' });
    });

    it('refreshes inside the threshold rather than on the render that goes stale', async () => {
        expect(
            decideSession({
                sessionJwt: await jwt(NEAR),
                refreshToken: 'vpr_live',
                browserToken: 'vps_live',
            }),
        ).toEqual({ action: 'refresh', refreshToken: 'vpr_live', mintBrowserSession: false });
    });

    it.each([
        ['an expired JWT', async () => await jwt(DEAD)],
        ['a corrupt JWT', async () => 'not-a-jwt'],
        ['no JWT at all', async () => undefined],
    ])('refreshes past %s when a refresh token remains', async (_label, make) => {
        expect(
            decideSession({
                sessionJwt: await make(),
                refreshToken: 'vpr_live',
                browserToken: 'vps_live',
            }),
        ).toEqual({ action: 'refresh', refreshToken: 'vpr_live', mintBrowserSession: false });
    });

    it('refreshes to re-mint when only the browser token is gone', async () => {
        // The JWT is untouched, so expiry alone would never trigger recovery —
        // and without it RSC stays authenticated while every browser API call
        // goes out anonymous.
        expect(
            decideSession({ sessionJwt: await jwt(LIVE), refreshToken: 'vpr_live' }),
        ).toEqual({ action: 'refresh', refreshToken: 'vpr_live', mintBrowserSession: true });
    });

    it('lets an unrenewable but still-live session play out its remaining minutes', async () => {
        // Nothing to refresh with, but interrupting a user who has minutes left
        // buys nothing — the JWT's own expiry ends it soon enough.
        expect(decideSession({ sessionJwt: await jwt(LIVE) })).toEqual({ action: 'pass' });
    });

    describe('signs out', () => {
        it('when nothing was presented at all', () => {
            expect(decideSession({})).toEqual({ action: 'sign-out' });
        });

        it('on an expired JWT with no refresh token', async () => {
            // THE REGRESSION. `__session` carries a 5-day maxAge around a
            // 15-minute token, so a presence check called this "signed in",
            // rendered, failed verification, and redirected to /login — which
            // read the still-live browser token and bounced straight back.
            expect(
                decideSession({
                    sessionJwt: await jwt(DEAD),
                    browserToken: 'vps_still_valid_for_30_days',
                }),
            ).toEqual({ action: 'sign-out' });
        });

        it('on a corrupt JWT with no refresh token', () => {
            expect(
                decideSession({ sessionJwt: 'not-a-jwt', browserToken: 'vps_live' }),
            ).toEqual({ action: 'sign-out' });
        });

        it('on a browser token alone', () => {
            // The other half of the same loop: the login widget trusts this
            // cookie, and nothing else in the app does.
            expect(decideSession({ browserToken: 'vps_live' })).toEqual({ action: 'sign-out' });
        });

        it('treating empty-string cookies as absent', () => {
            // What a cleared cookie looks like coming back in.
            expect(
                decideSession({ sessionJwt: '', refreshToken: '', browserToken: '' }),
            ).toEqual({ action: 'sign-out' });
        });
    });
});

describe('hasAnyLoginCookie', () => {
    it.each([
        [{}, false],
        [{ sessionJwt: '', refreshToken: '', browserToken: '' }, false],
        [{ browserToken: 'vps_live' }, true],
        [{ refreshToken: 'vpr_live' }, true],
        [{ sessionJwt: 'whatever' }, true],
    ])('%o → %s', (cookies, expected) => {
        expect(hasAnyLoginCookie(cookies)).toBe(expected);
    });
});
