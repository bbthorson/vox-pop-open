import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { AuthPort, AuthState, RecaptchaVerifierLike } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { usePhoneOtpFlow } from './use-phone-otp-flow';

// A reCAPTCHA verifier stub — the hook only forwards it to `signIn`.
const fakeVerifier: RecaptchaVerifierLike = {
    verify: () => Promise.resolve('recaptcha-token'),
    clear: () => {},
};

const SIGNED_IN: AuthState = {
    status: 'signed-in',
    user: { uid: 'user-1', phoneNumber: '+15558675309' },
};

/**
 * Build a fake AuthPort with the phone-OTP methods the hook touches, all
 * overridable per test. The rest return `not-signed-in` (unused here).
 */
function fakeAdapter(overrides: Partial<AuthPort> = {}): AuthPort {
    return {
        subscribe: () => () => {},
        getState: () => SIGNED_IN,
        whenReady: () => Promise.resolve(ok(SIGNED_IN)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        getRecaptchaVerifier: vi.fn(() => Promise.resolve(ok(fakeVerifier))),
        signIn: vi.fn(() =>
            Promise.resolve(ok({ method: 'firebase-phone' as const, confirmationId: 'cid-1' })),
        ),
        confirmSignIn: vi.fn(() => Promise.resolve(ok(undefined))),
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(ok(undefined)),
        ...overrides,
    };
}

function renderFlow(adapter: AuthPort, options?: Parameters<typeof usePhoneOtpFlow>[0]) {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
        <AuthAdapterScope adapter={adapter}>{children}</AuthAdapterScope>
    );
    return renderHook(() => usePhoneOtpFlow(options), { wrapper });
}

describe('usePhoneOtpFlow', () => {
    beforeEach(() => vi.clearAllMocks());

    it('sendOtp happy path: verifier → signIn → stores handle + starts cooldown', async () => {
        const adapter = fakeAdapter();
        const { result } = renderFlow(adapter);

        let res: { ok: boolean } | undefined;
        await act(async () => {
            res = await result.current.sendOtp({ digits: '5558675309' });
        });

        expect(res).toEqual({ ok: true });
        expect(adapter.getRecaptchaVerifier).toHaveBeenCalledTimes(1);
        expect(adapter.signIn).toHaveBeenCalledWith({
            method: 'firebase-phone',
            phoneNumber: '+15558675309',
            verifier: fakeVerifier,
        });
        expect(result.current.confirmationId).toBe('cid-1');
        expect(result.current.sentPhoneNumber).toBe('+15558675309');
        expect(result.current.resendCooldown).toBe(30);
        expect(result.current.error).toBeNull();
    });

    it('sendOtp rejects a short number without calling signIn', async () => {
        const adapter = fakeAdapter();
        const { result } = renderFlow(adapter);

        let res: { ok: boolean } | undefined;
        await act(async () => {
            res = await result.current.sendOtp({ digits: '555' });
        });

        expect(res?.ok).toBe(false);
        expect(adapter.signIn).not.toHaveBeenCalled();
        expect(result.current.error).toEqual({ code: 'invalid-credential', which: 'phone' });
        expect(result.current.confirmationId).toBeNull();
    });

    it('sendOtp surfaces a reCAPTCHA failure', async () => {
        const adapter = fakeAdapter({
            getRecaptchaVerifier: vi.fn(() =>
                Promise.resolve(err({ code: 'verification-misconfigured' as const, cause: 'bad key' })),
            ),
        });
        const { result } = renderFlow(adapter);

        let res: { ok: boolean; error?: { code: string } } | undefined;
        await act(async () => {
            res = await result.current.sendOtp({ digits: '5558675309' });
        });

        expect(res?.ok).toBe(false);
        expect(res?.error?.code).toBe('verification-misconfigured');
        expect(adapter.signIn).not.toHaveBeenCalled();
    });

    it('sendOtp surfaces a signIn failure', async () => {
        const adapter = fakeAdapter({
            signIn: vi.fn(() => Promise.resolve(err({ code: 'rate-limited' as const }))),
        });
        const { result } = renderFlow(adapter);

        let res: { ok: boolean; error?: { code: string } } | undefined;
        await act(async () => {
            res = await result.current.sendOtp({ digits: '5558675309' });
        });

        expect(res?.ok).toBe(false);
        expect(res?.error?.code).toBe('rate-limited');
        expect(result.current.confirmationId).toBeNull();
    });

    it('verifyOtp happy path returns the signed-in uid', async () => {
        const adapter = fakeAdapter();
        const { result } = renderFlow(adapter);

        await act(async () => {
            await result.current.sendOtp({ digits: '5558675309' });
        });

        let res: { ok: boolean; uid?: string } | undefined;
        await act(async () => {
            res = await result.current.verifyOtp('123456');
        });

        expect(adapter.confirmSignIn).toHaveBeenCalledWith({
            method: 'firebase-phone',
            confirmationId: 'cid-1',
            code: '123456',
        });
        expect(res).toEqual({ ok: true, uid: 'user-1' });
    });

    it('verifyOtp without a confirmation handle returns a code error', async () => {
        const adapter = fakeAdapter();
        const { result } = renderFlow(adapter);

        let res: { ok: boolean; error?: { code: string } } | undefined;
        await act(async () => {
            res = await result.current.verifyOtp('123456');
        });

        expect(res?.ok).toBe(false);
        expect(res?.error).toEqual({ code: 'invalid-credential', which: 'code' });
        expect(adapter.confirmSignIn).not.toHaveBeenCalled();
    });

    it('verifyOtp surfaces a wrong-code error', async () => {
        const adapter = fakeAdapter({
            confirmSignIn: vi.fn(() =>
                Promise.resolve(err({ code: 'invalid-credential' as const, which: 'code' as const })),
            ),
        });
        const { result } = renderFlow(adapter);

        await act(async () => {
            await result.current.sendOtp({ digits: '5558675309' });
        });

        let res: { ok: boolean } | undefined;
        await act(async () => {
            res = await result.current.verifyOtp('000000');
        });

        expect(res?.ok).toBe(false);
        expect(result.current.error).toEqual({ code: 'invalid-credential', which: 'code' });
    });

    it('resend re-sends to the captured number', async () => {
        const adapter = fakeAdapter();
        const { result } = renderFlow(adapter);

        await act(async () => {
            await result.current.sendOtp({ digits: '5558675309' });
        });
        await act(async () => {
            await result.current.resend();
        });

        expect(adapter.signIn).toHaveBeenCalledTimes(2);
        expect(adapter.signIn).toHaveBeenLastCalledWith(
            expect.objectContaining({ phoneNumber: '+15558675309' }),
        );
    });

    it('setCountryCode clears the digits', () => {
        const { result } = renderFlow(fakeAdapter());
        act(() => result.current.setPhoneDigits('5558675309'));
        expect(result.current.phoneDigits).toBe('5558675309');
        act(() => result.current.setCountryCode('+44'));
        expect(result.current.countryCode).toBe('+44');
        expect(result.current.phoneDigits).toBe('');
    });

    it('counts down the resend cooldown', async () => {
        vi.useFakeTimers();
        try {
            const adapter = fakeAdapter();
            const { result } = renderFlow(adapter);

            await act(async () => {
                await result.current.sendOtp({ digits: '5558675309' });
            });
            expect(result.current.resendCooldown).toBe(30);

            act(() => {
                vi.advanceTimersByTime(1000);
            });
            expect(result.current.resendCooldown).toBe(29);
        } finally {
            vi.useRealTimers();
        }
    });

    it('seeds initialDigits on mount', () => {
        const { result } = renderFlow(fakeAdapter(), { initialDigits: '5558675309' });
        expect(result.current.phoneDigits).toBe('5558675309');
        expect(result.current.isPhoneComplete).toBe(true);
    });
});
