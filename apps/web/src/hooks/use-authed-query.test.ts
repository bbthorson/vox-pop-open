import { renderHook } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import {
    useQuery,
    useInfiniteQuery,
    type UseQueryResult,
    type UseInfiniteQueryResult,
} from '@tanstack/react-query';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthedQuery, useAuthedInfiniteQuery } from './use-authed-query';

// Fully mock React Query so we can assert on the `enabled` flag the wrappers
// inject, without standing up a QueryClient.
vi.mock('@tanstack/react-query', () => ({
    useQuery: vi.fn(),
    useInfiniteQuery: vi.fn(),
}));

// Controllable auth state — set per test via `setAuth(...)`.
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
    useAuthState: vi.fn(),
}));

function setAuth(status: 'hydrating' | 'signed-in' | 'signed-out' | 'refresh-failed') {
    vi.mocked(useAuthState).mockReturnValue({ status } as ReturnType<typeof useAuthState>);
}

describe('useAuthedQuery', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useQuery).mockReturnValue({
            data: undefined,
            isLoading: false,
            isFetching: false,
        } as unknown as UseQueryResult);
    });

    it('disables the query while auth is hydrating and reports isAuthHydrating', () => {
        setAuth('hydrating');
        const { result } = renderHook(() =>
            useAuthedQuery({ queryKey: ['k'], queryFn: async () => 1 }),
        );
        expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
        expect(result.current.isAuthHydrating).toBe(true);
        expect(result.current.isAuthReady).toBe(false);
    });

    it('enables the query once signed-in', () => {
        setAuth('signed-in');
        const { result } = renderHook(() =>
            useAuthedQuery({ queryKey: ['k'], queryFn: async () => 1 }),
        );
        expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
        expect(result.current.isAuthReady).toBe(true);
        expect(result.current.isAuthHydrating).toBe(false);
    });

    it('disables the query when signed-out (and does NOT report hydrating)', () => {
        setAuth('signed-out');
        const { result } = renderHook(() =>
            useAuthedQuery({ queryKey: ['k'], queryFn: async () => 1 }),
        );
        expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
        expect(result.current.isAuthHydrating).toBe(false);
        expect(result.current.isAuthReady).toBe(false);
    });

    it("respects the caller's enabled:false even when signed-in", () => {
        setAuth('signed-in');
        renderHook(() =>
            useAuthedQuery({ queryKey: ['k'], queryFn: async () => 1, enabled: false }),
        );
        expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    });
});

describe('useAuthedInfiniteQuery', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useInfiniteQuery).mockReturnValue({
            data: undefined,
            isLoading: false,
        } as unknown as UseInfiniteQueryResult);
    });

    const opts = {
        queryKey: ['k'] as const,
        queryFn: async () => ({ items: [], nextCursor: null }),
        getNextPageParam: () => undefined,
        initialPageParam: undefined as string | undefined,
    };

    it('enables when signed-in', () => {
        setAuth('signed-in');
        renderHook(() => useAuthedInfiniteQuery(opts));
        expect(useInfiniteQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
    });

    it('disables while hydrating', () => {
        setAuth('hydrating');
        const { result } = renderHook(() => useAuthedInfiniteQuery(opts));
        expect(useInfiniteQuery).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
        expect(result.current.isAuthHydrating).toBe(true);
    });
});
