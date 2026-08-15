'use client';

import { useMemo } from 'react';
import { createAuthenticatedApi, type AuthenticatedApi } from '@vox-pop/bff-client/authenticated-client';
import { useAuthAdapter } from './auth-adapter-scope';

/**
 * `useAuthenticatedApi()` — the AuthPort-backed replacement for
 * `useAuth().authenticatedApi`.
 *
 * Phase C of the auth finalization (`specs/drafts/auth-finalization-plan.md`).
 * `AuthPort` deliberately has no HTTP client — token retrieval is
 * `getToken(): Result<string, AuthError>`. This hook composes the existing
 * `createAuthenticatedApi` (auto-Bearer + 401-retry transport) with a
 * `TokenProvider` backed by the current adapter's `getToken`, unwrapping the
 * `Result` to the legacy `string | null` the `TokenProvider` contract
 * expects. Consumers swap `const { authenticatedApi } = useAuth()` for
 * `const authenticatedApi = useAuthenticatedApi()` — call sites are
 * otherwise unchanged.
 *
 * The 401-retry path inside `createAuthenticatedApi` passes
 * `forceRefresh: true`; that flows through to `auth.getToken({ forceRefresh })`
 * — the one legitimate force-refresh (Step 4 of the plan).
 *
 * Stable across renders: `useAuthAdapter()` returns a module-singleton
 * adapter (or the stub constant), so the `useMemo` keyed on it doesn't
 * re-create the client — keeping consumers' `useCallback` deps from
 * thrashing, matching the old provider-created instance's stability.
 */
export function useAuthenticatedApi(): AuthenticatedApi {
    const auth = useAuthAdapter();
    return useMemo(
        () =>
            createAuthenticatedApi({
                getToken: async (forceRefresh) => {
                    const result = await auth.getToken({ forceRefresh });
                    if (!result.ok) {
                        // Collapsing to `null` here makes the API client throw a
                        // generic 401, which hides *why* the token failed. Log
                        // the non-benign causes (refresh-failed / session-lost /
                        // internal-error / …) for production diagnosis;
                        // not-signed-in and hydrating are normal (anonymous or
                        // still loading) and would just be log spam.
                        if (result.error.code !== 'not-signed-in' && result.error.code !== 'hydrating') {
                            console.error('[useAuthenticatedApi] token retrieval failed:', result.error);
                        }
                        return null;
                    }
                    return result.value;
                },
            }),
        [auth],
    );
}
