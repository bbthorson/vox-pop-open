import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import LoginWidget from './LoginWidget';
import { useSearchParams, useRouter } from 'next/navigation';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import React from 'react';

// Phase C: LoginWidget reads the AuthPort (useAuthState / useAuthAdapter /
// useAuthenticatedApi) instead of legacy `useAuth()`. We render it under a
// real `AuthAdapterScope` with a signed-out fake adapter — exercising the
// actual hook seam rather than mocking it.

vi.mock('next/navigation', () => ({
    useSearchParams: vi.fn(),
    useRouter: vi.fn(),
}));

vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    db: {},
    doc: vi.fn(),
    getDoc: vi.fn(),
    setDoc: vi.fn(),
}));

function fakeAdapter(state: AuthState): AuthPort {
    return {
        subscribe: () => () => {},
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        getRecaptchaVerifier: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(ok(undefined)),
    };
}

function renderSignedOut() {
    return render(
        <AuthAdapterScope adapter={fakeAdapter({ status: 'signed-out' })}>
            <LoginWidget />
        </AuthAdapterScope>,
    );
}

describe('LoginWidget unified flow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
        vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>);
    });

    it('starts on phone entry — phone-OTP-only after the magic-link drop', () => {
        renderSignedOut();
        // Phone input and Send code button confirm the phone phase is mounted.
        // The dial pad and "Use email instead" toggle are gone.
        expect(screen.getByRole('textbox')).toBeDefined();
        expect(screen.getByRole('button', { name: 'Send code' })).toBeDefined();
        expect(screen.queryByText('Use email instead')).toBeNull();
    });

    it('prefills a full E.164 ?phone= by stripping the US country code', () => {
        // +15558675309 must become (555) 867-5309, not (155) 586-7530 — the
        // leading `1` is the country code, not a local digit.
        vi.mocked(useSearchParams).mockReturnValue(
            new URLSearchParams('phone=%2B15558675309') as unknown as ReturnType<typeof useSearchParams>,
        );
        renderSignedOut();
        expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('(555) 867-5309');
    });
});
