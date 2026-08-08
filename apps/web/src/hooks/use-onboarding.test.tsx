import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useOnboarding } from './use-onboarding';

/**
 * Covers the mount-time "have you already onboarded?" check, added when that
 * check moved off a direct browser Firestore read (`getDoc(doc(db, 'users',
 * uid))` + `as ProfileView`) onto `GET /users/me`.
 *
 * The branch that matters is the one the two data sources express
 * differently: Firestore said "no profile" with `snapshot.exists() === false`,
 * while the BFF says it with a **200 whose data is `null`** — a signed-in but
 * un-onboarded account is a normal state, not a 404. Reading that null as a
 * profile would hand `getRedirectPath` a falsy user and bounce a user who is
 * mid-wizard to /login, so it is asserted directly.
 */

const push = vi.fn();
const getData = vi.fn();

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push }),
    useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ getData }),
}));

const SIGNED_IN: AuthState = {
    status: 'signed-in',
    user: { uid: 'user-1', phoneNumber: null },
};

function fakeAdapter(state: AuthState): AuthPort {
    return {
        subscribe: () => () => {},
        getState: () => state,
        whenReady: () => Promise.resolve(ok(state)),
        getToken: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmSignIn: () => Promise.resolve(err({ code: 'not-signed-in' })),
        linkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        confirmLinkPhone: () => Promise.resolve(err({ code: 'not-signed-in' })),
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

function makeWrapper(state: AuthState) {
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
        <AuthAdapterScope adapter={fakeAdapter(state)}>{children}</AuthAdapterScope>
    );
    return Wrapper;
}

describe('useOnboarding — already-onboarded check', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('signed-out → never calls the API', async () => {
        renderHook(() => useOnboarding(), {
            wrapper: makeWrapper({ status: 'signed-out' }),
        });

        await waitFor(() => expect(getData).not.toHaveBeenCalled());
        expect(push).not.toHaveBeenCalled();
    });

    it('profile with a handle → redirects out of the wizard', async () => {
        getData.mockResolvedValue({ uid: 'user-1', handle: 'devtester' });

        renderHook(() => useOnboarding(), { wrapper: makeWrapper(SIGNED_IN) });

        await waitFor(() => expect(getData).toHaveBeenCalledWith('/users/me'));
        await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
    });

    it('profile without a handle → stays on the wizard', async () => {
        getData.mockResolvedValue({ uid: 'user-1', handle: null });

        renderHook(() => useOnboarding(), { wrapper: makeWrapper(SIGNED_IN) });

        await waitFor(() => expect(getData).toHaveBeenCalledWith('/users/me'));
        expect(push).not.toHaveBeenCalled();
    });

    it('null profile (signed in, not onboarded) → stays on the wizard', async () => {
        // The regression guard: a 200/null must not be treated as "no user"
        // and bounced to /login.
        getData.mockResolvedValue(null);

        renderHook(() => useOnboarding(), { wrapper: makeWrapper(SIGNED_IN) });

        await waitFor(() => expect(getData).toHaveBeenCalledWith('/users/me'));
        expect(push).not.toHaveBeenCalled();
    });

    it('API failure → swallowed, wizard still usable', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        getData.mockRejectedValue(new Error('network'));

        renderHook(() => useOnboarding(), { wrapper: makeWrapper(SIGNED_IN) });

        await waitFor(() => expect(getData).toHaveBeenCalledWith('/users/me'));
        expect(push).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });
});
