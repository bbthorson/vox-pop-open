import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '@vox-pop/bff-client/client';
import { HttpOtpAuthAdapter } from './http-otp-adapter';

/**
 * `HttpOtpAuthAdapter` shipped with no tests, which is how apps/public went out
 * with a phone-OTP flow that could not send a single code. These cover the
 * contract the shared `usePhoneOtpFlow` + `AuthGate` actually depend on.
 */

const { postData } = vi.hoisted(() => ({ postData: vi.fn() }));

vi.mock('@vox-pop/bff-client/client', async () => {
    const actual = await vi.importActual<typeof import('@vox-pop/bff-client/client')>(
        '@vox-pop/bff-client/client',
    );
    return { ...actual, api: { ...actual.api, postData } };
});

const BFF_PROFILE = {
    id: 'uid-abc',
    phoneNumber: '+15558675309',
    displayName: null,
    handle: null,
    avatarUrl: null,
    bio: null,
    website: null,
    links: [],
    stats: { followers: 0, following: 0, prompts: 0 },
    unreadReplyCount: 0,
    newReplierCount: 0,
};

const SESSION_KEY = 'voxpop_responder_session_v2';
const PORT_USER = { uid: 'uid-abc', phoneNumber: '+15558675309' };

/** Hours from now as an ISO string — the shape of the BFF's `accessExpiresAt`. */
function expiryIn(hours: number): string {
    return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

/**
 * A `/auth/otp/verify` response, in its phase-4 shape: one credential.
 *
 * It carried a second — `sessionToken`, the opaque `vps_` bearer — from phase 2
 * until phase 4 deleted it. See the deploy-skew test below, which puts it back
 * deliberately.
 */
function verifyResponse(overrides: Record<string, unknown> = {}) {
    return {
        accessToken: 'jwt.responder.token',
        accessExpiresAt: expiryIn(12),
        user: BFF_PROFILE,
        ...overrides,
    };
}

/** Write a persisted session envelope directly, as a previous page load would. */
function persistSession(accessToken: string, expiresAt: string, user: unknown = PORT_USER) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ accessToken, expiresAt, user }));
}

describe('HttpOtpAuthAdapter', () => {
    beforeEach(() => {
        vi.useRealTimers();
        localStorage.clear();
    });
    afterEach(() => {
        vi.useRealTimers();
        localStorage.clear();
    });

    it('signIn posts the number and returns it as the confirmation handle', async () => {
        postData.mockResolvedValueOnce({ status: 'pending', phoneNumber: '+15558675309' });
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.signIn({
            method: 'phone-otp',
            phoneNumber: '+15558675309',
        });

        expect(postData).toHaveBeenCalledWith('/auth/otp/send', {
            phoneNumber: '+15558675309',
            captchaToken: undefined,
        });
        expect(result).toEqual({
            ok: true,
            value: { method: 'phone-otp', confirmationId: '+15558675309' },
        });
    });

    it('confirmSignIn maps the BFF profile `id` onto the port user `uid`', async () => {
        // The adapter used to store the profile verbatim, so every consumer
        // downstream read `user.uid === undefined` while looking signed in.
        postData.mockResolvedValueOnce(verifyResponse());
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(result.ok).toBe(true);
        expect(adapter.getState()).toEqual({ status: 'signed-in', user: PORT_USER });
    });

    it('holds the responder JWT and ignores a stray legacy bearer', async () => {
        // apps/public and the BFF deploy separately, so this adapter can meet a
        // server that predates phase 4 and still sends `sessionToken`. It must
        // present the JWT and never adopt the opaque token — which is also the
        // phase-3a assertion, back when that field was the normal case.
        postData.mockResolvedValueOnce(verifyResponse({ sessionToken: 'vps_legacy' }));
        const adapter = new HttpOtpAuthAdapter();
        await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(await adapter.getToken()).toEqual({ ok: true, value: 'jwt.responder.token' });
        expect(localStorage.getItem(SESSION_KEY)).not.toContain('vps_legacy');
    });

    it('persists the port-shaped user and restores it on the next page load', async () => {
        postData.mockResolvedValueOnce(verifyResponse());
        await new HttpOtpAuthAdapter().confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(JSON.parse(localStorage.getItem(SESSION_KEY)!).user).toEqual(PORT_USER);

        const restored = new HttpOtpAuthAdapter();
        expect(restored.getState()).toEqual({ status: 'signed-in', user: PORT_USER });
        expect(await restored.getToken()).toEqual({ ok: true, value: 'jwt.responder.token' });
    });

    it('discards a persisted session whose user fails the port shape', async () => {
        // A blob carrying the raw BFF profile (`{ id }`, not `{ uid }`). Signing
        // the user out (they re-OTP) beats hydrating a user with no uid.
        persistSession('jwt.responder.token', expiryIn(6), BFF_PROFILE);

        const adapter = new HttpOtpAuthAdapter();

        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(await adapter.getToken()).toEqual({ ok: false, error: { code: 'not-signed-in' } });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('does not restore a session whose token has already expired', async () => {
        // The `vps_` failure this replaces: a 30-day bearer restored a session
        // that looked live, and the user found out at reply-upload time.
        persistSession('jwt.responder.token', expiryIn(-1));

        const adapter = new HttpOtpAuthAdapter();

        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('does not restore a session whose expiry is unparseable', async () => {
        // `Date.parse` answers NaN, and every comparison against NaN is false —
        // so an unchecked NaN reads as "not expired".
        persistSession('jwt.responder.token', 'not-a-date');

        expect(new HttpOtpAuthAdapter().getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('sweeps the pre-collapse `vps_` keys on boot', async () => {
        localStorage.setItem('voxpop_http_session_token', 'vps_tok');
        localStorage.setItem('voxpop_http_session_user', JSON.stringify(PORT_USER));

        const adapter = new HttpOtpAuthAdapter();

        // No migration — a `vps_` session is a different credential, so the
        // only correct reading of one is "sign in again".
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem('voxpop_http_session_token')).toBeNull();
        expect(localStorage.getItem('voxpop_http_session_user')).toBeNull();
    });

    it('ends the session when the token expires mid-visit', async () => {
        // A public prompt page is a tab someone leaves open, so the session can
        // die during a visit and not just between visits. Withholding the token
        // without ending the session would leave the UI showing a signed-in
        // phone number that can no longer authenticate anything.
        postData.mockResolvedValueOnce(verifyResponse({ accessExpiresAt: expiryIn(12) }));
        const adapter = new HttpOtpAuthAdapter();
        await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });
        expect(adapter.getState().status).toBe('signed-in');

        vi.useFakeTimers();
        vi.advanceTimersByTime(13 * 60 * 60 * 1000);

        expect(await adapter.getToken()).toEqual({ ok: false, error: { code: 'not-signed-in' } });
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('treats a token inside the expiry skew as already expired', async () => {
        // 10 seconds of validity is not enough to build, send and route the
        // request; it would pass the check here and fail at the BFF.
        persistSession('jwt.responder.token', new Date(Date.now() + 10_000).toISOString());

        expect(new HttpOtpAuthAdapter().getState()).toEqual({ status: 'signed-out' });
    });

    it('fails the sign-in when the verify response carries no usable expiry', async () => {
        // Rather than defaulting a lifetime: a session whose expiry is unknown
        // cannot be expired safely. See § 3.5 — no backward compatibility.
        postData.mockResolvedValueOnce(verifyResponse({ accessExpiresAt: 'nonsense' }));
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error.code).toBe('internal-error');
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('classifies a 429 as rate-limited rather than a bad phone number', async () => {
        // Every failure used to collapse into `invalid-credential`, so a
        // rate-limited send told the user to check a number that was fine.
        postData.mockRejectedValueOnce(new ApiError(429, 'Too many SMS attempts'));

        const result = await new HttpOtpAuthAdapter().signIn({
            method: 'phone-otp',
            phoneNumber: '+15558675309',
        });

        expect(result).toEqual({ ok: false, error: { code: 'rate-limited' } });
    });

    it('classifies a 400 on verify as a bad code', async () => {
        postData.mockRejectedValueOnce(new ApiError(400, 'Invalid verification code'));

        const result = await new HttpOtpAuthAdapter().confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '000000',
        });

        expect(result).toEqual({
            ok: false,
            error: { code: 'invalid-credential', which: 'code' },
        });
    });

    it('classifies a network failure as internal-error, not a bad credential', async () => {
        postData.mockRejectedValueOnce(new TypeError('Failed to fetch'));

        const result = await new HttpOtpAuthAdapter().signIn({
            method: 'phone-otp',
            phoneNumber: '+15558675309',
        });

        expect(result.ok).toBe(false);
        expect(result.ok === false && result.error.code).toBe('internal-error');
    });

    it('signOut clears the token, the state and the persisted session', async () => {
        postData.mockResolvedValueOnce(verifyResponse());
        const adapter = new HttpOtpAuthAdapter();
        await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        await adapter.signOut();

        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(await adapter.getToken()).toEqual({ ok: false, error: { code: 'not-signed-in' } });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });

    it('notifies subscribers when an expired token ends the session', async () => {
        // The gate re-renders off this callback. Clearing the token without
        // emitting would leave the sign-in UI unmounted.
        persistSession('jwt.responder.token', expiryIn(12));
        const adapter = new HttpOtpAuthAdapter();

        const seen: string[] = [];
        adapter.subscribe((state) => seen.push(state.status));
        expect(seen).toEqual(['signed-in']);

        vi.useFakeTimers();
        vi.advanceTimersByTime(13 * 60 * 60 * 1000);
        await adapter.getToken();

        expect(seen).toEqual(['signed-in', 'signed-out']);
    });
});

describe('HttpOtpAuthAdapter.completeAtprotoSignIn', () => {
    beforeEach(() => {
        localStorage.clear();
        postData.mockReset();
    });

    const ATPROTO_PROFILE = {
        ...BFF_PROFILE,
        phoneNumber: null,
        bluesky: { handle: 'replier.bsky.social', did: 'did:plc:replier' },
    };

    it('redeems the code with the verifier and signs in with the handle and no phone', async () => {
        postData.mockResolvedValue(verifyResponse({ user: ATPROTO_PROFILE }));
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.completeAtprotoSignIn('the-code', 'the-verifier');

        expect(result.ok).toBe(true);
        expect(postData).toHaveBeenCalledWith('/auth/atproto/responder', {
            code: 'the-code',
            verifier: 'the-verifier',
        });
        expect(adapter.getState()).toEqual({
            status: 'signed-in',
            user: { uid: 'uid-abc', phoneNumber: null, atprotoHandle: 'replier.bsky.social' },
        });
        // Persisted like an SMS session, so a reload keeps the replier signed in.
        expect(new HttpOtpAuthAdapter().getState()).toMatchObject({ status: 'signed-in' });
    });

    it('stays signed out when the code is refused', async () => {
        postData.mockRejectedValue(new ApiError(400, 'Invalid or expired sign-in code'));
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.completeAtprotoSignIn('used-code', 'the-verifier');

        expect(result.ok).toBe(false);
        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    });
});
