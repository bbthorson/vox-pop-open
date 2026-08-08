import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { ok, err } from '@vox-pop/web-auth/ports/auth-port';
import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useBadgeCounts } from './use-badge-counts';

/**
 * `useBadgeCounts` polls `GET /users/me` through the auth-gated query wrapper.
 *
 * It used to hold a Firestore `onSnapshot` on `users/{uid}` — the last realtime
 * subscription in the dashboard, dropped in identity phase 1 along with the
 * Firebase client SDK. What's asserted here is the gate contract that replaced
 * it: signed-out never fetches and resolves to zeros (not a stuck spinner),
 * signed-in fetches and surfaces the counts off the profile.
 */

const getData = vi.fn();

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ getData }),
}));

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
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>
            <AuthAdapterScope adapter={fakeAdapter(state)}>{children}</AuthAdapterScope>
        </QueryClientProvider>
    );
    return Wrapper;
}

describe('useBadgeCounts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('signed-out → never fetches, zeroed counts, not loading', () => {
        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'signed-out' }),
        });

        expect(getData).not.toHaveBeenCalled();
        expect(result.current.counts).toEqual({ unreadCount: 0, newReplierCount: 0 });
        // Signed-out is a settled answer, not a pending one — gating loading on
        // `isPending` alone would spin forever here.
        expect(result.current.loading).toBe(false);
    });

    it('signed-in → fetches the profile and surfaces its counts', async () => {
        getData.mockResolvedValueOnce({
            id: 'u-1',
            unreadReplyCount: 3,
            newReplierCount: 2,
        });

        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } }),
        });

        await waitFor(() => {
            expect(result.current.counts).toEqual({ unreadCount: 3, newReplierCount: 2 });
        });
        expect(getData).toHaveBeenCalledWith('/users/me');
        expect(result.current.loading).toBe(false);
    });

    it('hydrating → reports loading without fetching', () => {
        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'hydrating' }),
        });

        expect(getData).not.toHaveBeenCalled();
        expect(result.current.loading).toBe(true);
    });

    it('treats missing counts on the profile as zero', async () => {
        getData.mockResolvedValueOnce({ id: 'u-1' });

        const { result } = renderHook(() => useBadgeCounts(), {
            wrapper: makeWrapper({ status: 'signed-in', user: { uid: 'u-1', phoneNumber: null } }),
        });

        await waitFor(() => {
            expect(result.current.loading).toBe(false);
        });
        expect(result.current.counts).toEqual({ unreadCount: 0, newReplierCount: 0 });
    });
});
