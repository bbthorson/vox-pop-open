import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useBadgeCounts } from './use-badge-counts';

/**
 * Regression test added with the Phase C read-state migration of
 * `useBadgeCounts` from legacy `useAuth()` (`user`) to `useAuthState()`.
 * The hook gates its Firestore `onSnapshot` subscription on the signed-in
 * uid, so we mock the firebase client and assert: signed-out never
 * subscribes (and reports zeroed counts), signed-in subscribes against the
 * uid's user doc and surfaces the snapshot counts. Exercises the real
 * `useAuthState` seam under an `AuthAdapterScope`, not a mock of it.
 */

const { doc, onSnapshot } = vi.hoisted(() => ({
    doc: vi.fn((...args: unknown[]) => ({ __ref: args })),
    onSnapshot: vi.fn(),
}));

vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    db: { __db: true },
    doc,
    onSnapshot,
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
        signOut: () => Promise.resolve(err({ code: 'not-signed-in' })),
    };
}

function makeWrapper(state: AuthState) {
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
        <AuthAdapterScope adapter={fakeAdapter(state)}>{children}</AuthAdapterScope>
    );
    return Wrapper;
}

describe('useBadgeCounts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        onSnapshot.mockReturnValue(() => {});
    });

    it('signed-out → no subscription, zeroed counts, not loading', () => {
        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'signed-out' }),
        });

        expect(onSnapshot).not.toHaveBeenCalled();
        expect(result.current.counts).toEqual({ unreadCount: 0, newReplierCount: 0 });
        expect(result.current.loading).toBe(false);
    });

    it('signed-in → subscribes to the user doc and surfaces snapshot counts', () => {
        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } }),
        });

        expect(doc).toHaveBeenCalledWith({ __db: true }, 'users', 'u-1');
        expect(onSnapshot).toHaveBeenCalledTimes(1);
        // Loading stays true until the first snapshot resolves.
        expect(result.current.loading).toBe(true);

        // Drive the success callback like a Firestore snapshot would.
        const onNext = onSnapshot.mock.calls[0][1] as (snap: unknown) => void;
        act(() => {
            onNext({
                exists: () => true,
                data: () => ({ unreadReplyCount: 3, newReplierCount: 2 }),
            });
        });

        expect(result.current.counts).toEqual({ unreadCount: 3, newReplierCount: 2 });
        expect(result.current.loading).toBe(false);
    });
});
