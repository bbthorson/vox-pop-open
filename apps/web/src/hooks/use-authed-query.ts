'use client';

import {
    useQuery,
    useInfiniteQuery,
    type UseQueryOptions,
    type UseQueryResult,
    type UseInfiniteQueryOptions,
    type UseInfiniteQueryResult,
    type InfiniteData,
    type QueryKey,
} from '@tanstack/react-query';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';

/**
 * Shared auth-gated React Query wrappers for the dashboard's data hooks.
 *
 * Every authenticated dashboard query (Replies feed + search, Prompts list,
 * People list, …) goes through these so all tabs talk to the backend the
 * SAME way: identical transport (`authenticatedApi.getData`), identical auth
 * gating, identical loading semantics.
 *
 * Why the gate exists: the AuthPort's `getToken()` returns `null` while the
 * adapter is still `hydrating`. A query that fires in that window sends an
 * unauthenticated request → core-api `401` → a stale empty result that never
 * self-heals (the query key doesn't change when auth later resolves). So we
 * only enable the query once the viewer is `signed-in`; when auth transitions
 * to `signed-in`, React Query re-runs the query automatically.
 *
 * Gate truth table (status → behaviour):
 *   - `hydrating`     → query disabled, `isAuthHydrating` true (render loading)
 *   - `signed-in`     → query enabled (subject to the caller's own `enabled`)
 *   - `signed-out` /
 *     `refresh-failed`→ query disabled; resolves to its empty state, NOT an
 *                       infinite spinner (callers gate loading on
 *                       `isAuthHydrating`, not `!isAuthReady`)
 *
 * Originally extracted from the bespoke gate added to `useReplySearch` (#568).
 */

export interface AuthGateExtras {
    /** True while the auth adapter is still determining the session. */
    isAuthHydrating: boolean;
    /** True once the viewer is signed in and authenticated requests can fire. */
    isAuthReady: boolean;
}

function useAuthGate(): AuthGateExtras {
    const status = useAuthState().status;
    return {
        isAuthHydrating: status === 'hydrating',
        isAuthReady: status === 'signed-in',
    };
}

/**
 * `useQuery` that only fires once the viewer is authenticated.
 *
 * Accepts the same options as `useQuery`, except `enabled` is narrowed to a
 * plain boolean (the dashboard never uses the function form) — the caller's
 * `enabled` is AND-ed with auth-readiness.
 */
export function useAuthedQuery<
    TQueryFnData = unknown,
    TError = Error,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
>(
    options: Omit<UseQueryOptions<TQueryFnData, TError, TData, TQueryKey>, 'enabled'> & {
        enabled?: boolean;
    },
): UseQueryResult<TData, TError> & AuthGateExtras {
    const gate = useAuthGate();
    const result = useQuery({
        ...options,
        enabled: (options.enabled ?? true) && gate.isAuthReady,
    });
    // `Object.create(result)` (not mutation) keeps `result` untouched — it may be
    // frozen — and inherits its getters, preserving React Query's access-tracking
    // optimization; the gate fields are added as own props on the new object.
    return Object.assign(Object.create(result), gate);
}

/**
 * `useInfiniteQuery` that only fires once the viewer is authenticated.
 * Same gating contract as {@link useAuthedQuery}.
 */
export function useAuthedInfiniteQuery<
    TQueryFnData = unknown,
    TError = Error,
    TData = InfiniteData<TQueryFnData>,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = unknown,
>(
    options: Omit<
        UseInfiniteQueryOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
        'enabled'
    > & { enabled?: boolean },
): UseInfiniteQueryResult<TData, TError> & AuthGateExtras {
    const gate = useAuthGate();
    const result = useInfiniteQuery({
        ...options,
        enabled: (options.enabled ?? true) && gate.isAuthReady,
    });
    // `Object.create(result)` (not mutation) keeps `result` untouched — it may be
    // frozen — and inherits its getters, preserving React Query's access-tracking
    // optimization; the gate fields are added as own props on the new object.
    return Object.assign(Object.create(result), gate);
}
