'use client';

/**
 * AuthAdapterScope — injects an `AuthPort` adapter into a React subtree.
 *
 * Step 6 of `specs/drafts/auth-finalization-plan.md` (§ Phase A), the
 * "topology first" slice. This is the root-persistent provider the hoist
 * needs: a single context that holds the *current* `AuthPort`, swappable
 * per-subtree without unmounting.
 *
 * ## Why this exists / the remount-race fix
 *
 * Today each route group mounts its own `<AuthenticatedProviders>` (and
 * thus its own `FirebaseAuthProvider`). Navigating between groups
 * (`(dashboard)` → `(focus)` → `(public)`) unmounts one and mounts
 * another — the cross-route-group remount race that amplified Bug 3.
 *
 * The fix has two halves:
 *   1. The adapter context is mounted at the **root** (`app/layout.tsx`),
 *      defaulting to the Firebase-free `stubAuthAdapter`. The root mount
 *      survives all navigation.
 *   2. Authenticated layouts inject the `FirebaseAuthAdapter` — but that
 *      adapter is a **module singleton** (see
 *      `lib/auth/firebase-adapter-instance.ts`), so even when the
 *      injecting `<AuthAdapterScope>` remounts on navigation, the
 *      adapter instance — and its `onAuthStateChanged` subscription +
 *      state — persists. Auth state no longer resets on cross-group nav.
 *
 * ## SDK-chunk boundary (do not break)
 *
 * This file imports ONLY the stub adapter + the port type — never
 * `firebase-adapter.ts` or `@/lib/firebase/client`. That keeps it
 * Firebase-free so the root mount doesn't drag the ~200kB Firebase SDK
 * onto anonymous routes (PR #397). The Firebase adapter is imported
 * exclusively by `AuthenticatedProviders` (an authenticated-only path).
 *
 * ## Scope of this step
 *
 * Topology only. The legacy `useAuth()` / `FirebaseAuthProvider` surface
 * is untouched and remains the contract every current consumer reads
 * from. Migrating those 27 consumers onto `useAuthAdapter()` is Phase C
 * (the `port-useauth-consumer` skill), done incrementally. Until then
 * `useAuthAdapter()` has no production consumers — it's the seam they'll
 * move onto.
 */

import React, { createContext, useContext, useSyncExternalStore } from 'react';
import type { AuthPort, AuthState } from '@vox-pop/web-auth/ports/auth-port';
import { stubAuthAdapter } from '@vox-pop/web-auth/lib/auth/stub-adapter';

/**
 * Defaults to the stub so a consumer rendered outside any scope still
 * gets a predictable `signed-out` `AuthPort` (never `undefined`, never a
 * throw) — the same "no trap" guarantee the stub adapter was built for.
 */
const AuthAdapterContext = createContext<AuthPort>(stubAuthAdapter);

/**
 * Stable server/initial-hydration snapshot for `useAuthState`. The server
 * always renders with the stub (`signed-out`), so this matches it. Kept as
 * a module constant (not an inline literal) so `useSyncExternalStore`
 * doesn't see a new reference on every call.
 */
const SERVER_AUTH_STATE: AuthState = { status: 'signed-out' };

export function AuthAdapterScope({
    adapter = stubAuthAdapter,
    children,
}: {
    /** The `AuthPort` to expose to this subtree. Defaults to the stub. */
    adapter?: AuthPort;
    children: React.ReactNode;
}) {
    return (
        <AuthAdapterContext.Provider value={adapter}>
            {children}
        </AuthAdapterContext.Provider>
    );
}

/**
 * Read the current `AuthPort` for this subtree. Returns the
 * nearest-enclosing scope's adapter, or `stubAuthAdapter` if none.
 */
export function useAuthAdapter(): AuthPort {
    return useContext(AuthAdapterContext);
}

/**
 * Subscribe to the current `AuthState`, re-rendering on every transition.
 *
 * The read-half companion to `useAuthAdapter` and the seam Phase C
 * consumers should migrate their `user`/`loading` reads onto. Built on
 * `useSyncExternalStore` so it's hydration-safe: the server (and the
 * initial client hydration pass) snapshot `signed-out` — matching the
 * stub the server renders with — then the client swaps to the live
 * adapter state. Hand-rolling `subscribe`/`getState` in each consumer
 * would risk the SSR(stub)↔client(firebase) mismatch this avoids.
 *
 * Safe with both adapters: their `getState()` returns a stable reference
 * between transitions (the stub a constant; the Firebase adapter its
 * cached `state`), so `useSyncExternalStore` won't loop.
 */
export function useAuthState(): AuthState {
    const adapter = useAuthAdapter();
    return useSyncExternalStore(
        (onChange) => adapter.subscribe(onChange),
        () => adapter.getState(),
        () => SERVER_AUTH_STATE,
    );
}
