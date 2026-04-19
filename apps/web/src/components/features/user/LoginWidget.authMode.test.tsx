import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

    it('should start on phone entry by default', () => {
        render(<LoginWidget />);
        // DialPad renders its own prompt text + numeric keys instead of a
        // labeled <Input>. Presence of the "1" key + "Use email instead"
        // link is enough to assert the phone phase is mounted.
        expect(screen.getByRole('button', { name: '1' })).toBeDefined();
        expect(screen.getByText('Use email instead')).toBeDefined();
    });

    it('should switch to email entry when "Use email instead" is clicked', async () => {
        const user = userEvent.setup();
        render(<LoginWidget />);
        await user.click(screen.getByText('Use email instead'));
        expect(screen.getByLabelText(/Email Address/i)).toBeDefined();
        expect(screen.getByText('Use phone instead')).toBeDefined();
    });

    it('should switch back to phone from email entry', async () => {
        const user = userEvent.setup();
        render(<LoginWidget />);
        await user.click(screen.getByText('Use email instead'));
        await user.click(screen.getByText('Use phone instead'));
        expect(screen.getByRole('button', { name: '1' })).toBeDefined();
    });
});
