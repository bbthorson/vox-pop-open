import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import LoginWidget from './LoginWidget';
import { useAuth } from '../../auth/FirebaseAuthProvider';
import { useSearchParams, useRouter } from 'next/navigation';
import React from 'react';

// Mock dependencies
vi.mock('../../auth/FirebaseAuthProvider', () => ({
    useAuth: vi.fn(),
}));

vi.mock('next/navigation', () => ({
    useSearchParams: vi.fn(),
    useRouter: vi.fn(),
}));

vi.mock('@/lib/firebase/client', () => ({
    db: {},
    RecaptchaVerifier: vi.fn(),
    doc: vi.fn(),
    getDoc: vi.fn(),
    setDoc: vi.fn(),
    auth: { settings: {} }
}));

describe('LoginWidget unified flow', () => {
    const mockAuthService = {
        isSignInWithEmailLink: vi.fn().mockReturnValue(false),
        onAuthStateChanged: vi.fn().mockReturnValue(() => { }),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useRouter).mockReturnValue({ push: vi.fn() } as unknown as ReturnType<typeof useRouter>);
        vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>);
        vi.mocked(useAuth).mockReturnValue({
            auth: { settings: {} } as unknown as ReturnType<typeof useAuth>['auth'],
            authService: mockAuthService as unknown as ReturnType<typeof useAuth>['authService'],
            user: null,
            logout: vi.fn(),
            loading: false,
            app: {} as unknown as ReturnType<typeof useAuth>['app'],
            db: {} as unknown as ReturnType<typeof useAuth>['db'],
            storage: {} as unknown as ReturnType<typeof useAuth>['storage'],
            loginWithToken: vi.fn(),
        } as unknown as ReturnType<typeof useAuth>);
    });

    it('starts on phone entry (the DialPad) — phone-OTP-only after the magic-link drop', () => {
        render(<LoginWidget />);
        // DialPad renders numeric keys; the "1" key confirms the phone phase
        // is mounted. The "Use email instead" toggle is gone — magic link was
        // dropped, so phone OTP is the sole login path.
        expect(screen.getByRole('button', { name: '1' })).toBeDefined();
        expect(screen.queryByText('Use email instead')).toBeNull();
    });
});
