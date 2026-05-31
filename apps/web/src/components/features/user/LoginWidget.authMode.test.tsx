import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import LoginWidget from './LoginWidget';
import { useSearchParams, useRouter } from 'next/navigation';
import type { AuthPort, AuthState } from '@vox-pop/core/ports/auth-port';
import { ok, err } from '@vox-pop/core/ports/auth-port';
import { AuthAdapterScope } from '@/components/auth/auth-adapter-scope';
import React from 'react';

// Phase C: LoginWidget reads the AuthPort (useAuthState / useAuthAdapter /
// useAuthenticatedApi) instead of legacy `useAuth()`. We render it under a
// real `AuthAdapterScope` with a signed-out fake adapter — exercising the
// actual hook seam rather than mocking it.

vi.mock('next/navigation', () => ({
    useSearchParams: vi.fn(),
    useRouter: vi.fn(),
}));

vi.mock('@/lib/firebase/client', () => ({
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

    it('starts on phone entry (the DialPad) — phone-OTP-only after the magic-link drop', () => {
        renderSignedOut();
        // DialPad renders numeric keys; the "1" key confirms the phone phase
        // is mounted. The "Use email instead" toggle is gone — magic link was
        // dropped, so phone OTP is the sole login path.
        expect(screen.getByRole('button', { name: '1' })).toBeDefined();
        expect(screen.queryByText('Use email instead')).toBeNull();
    });
});
