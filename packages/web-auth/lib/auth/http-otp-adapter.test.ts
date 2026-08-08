import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '@vox-pop/web-api/client';
import { HttpOtpAuthAdapter } from './http-otp-adapter';

/**
 * `HttpOtpAuthAdapter` shipped with no tests, which is how apps/public went out
 * with a phone-OTP flow that could not send a single code. These cover the
 * contract the shared `usePhoneOtpFlow` + `AuthGate` actually depend on.
 */

const { postData } = vi.hoisted(() => ({ postData: vi.fn() }));

vi.mock('@vox-pop/web-api/client', async () => {
    const actual = await vi.importActual<typeof import('@vox-pop/web-api/client')>(
        '@vox-pop/web-api/client',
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

describe('HttpOtpAuthAdapter', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });
    afterEach(() => localStorage.clear());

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
        postData.mockResolvedValueOnce({ sessionToken: 'vps_tok', user: BFF_PROFILE });
        const adapter = new HttpOtpAuthAdapter();

        const result = await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(result.ok).toBe(true);
        expect(adapter.getState()).toEqual({
            status: 'signed-in',
            user: { uid: 'uid-abc', phoneNumber: '+15558675309' },
        });
        expect(await adapter.getToken()).toEqual({ ok: true, value: 'vps_tok' });
    });

    it('persists the port-shaped user and restores it on the next page load', async () => {
        postData.mockResolvedValueOnce({ sessionToken: 'vps_tok', user: BFF_PROFILE });
        await new HttpOtpAuthAdapter().confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        expect(JSON.parse(localStorage.getItem('voxpop_http_session_user')!)).toEqual({
            uid: 'uid-abc',
            phoneNumber: '+15558675309',
        });

        const restored = new HttpOtpAuthAdapter();
        expect(restored.getState()).toEqual({
            status: 'signed-in',
            user: { uid: 'uid-abc', phoneNumber: '+15558675309' },
        });
    });

    it('discards a persisted session written in the old `{ id }` shape', async () => {
        // Sessions stored by the pre-fix build carry the raw BFF profile. Signing
        // the user out (they re-OTP) beats hydrating a user with no uid.
        localStorage.setItem('voxpop_http_session_token', 'vps_tok');
        localStorage.setItem('voxpop_http_session_user', JSON.stringify(BFF_PROFILE));

        const adapter = new HttpOtpAuthAdapter();

        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(await adapter.getToken()).toEqual({ ok: false, error: { code: 'not-signed-in' } });
        expect(localStorage.getItem('voxpop_http_session_token')).toBeNull();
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
        postData.mockResolvedValueOnce({ sessionToken: 'vps_tok', user: BFF_PROFILE });
        const adapter = new HttpOtpAuthAdapter();
        await adapter.confirmSignIn({
            method: 'phone-otp',
            confirmationId: '+15558675309',
            code: '123456',
        });

        await adapter.signOut();

        expect(adapter.getState()).toEqual({ status: 'signed-out' });
        expect(localStorage.getItem('voxpop_http_session_token')).toBeNull();
        expect(localStorage.getItem('voxpop_http_session_user')).toBeNull();
    });
});
