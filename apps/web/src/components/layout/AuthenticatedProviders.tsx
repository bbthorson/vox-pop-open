'use client';

import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getFirebaseAuthAdapter } from '@vox-pop/web-auth/lib/auth/firebase-adapter-instance';
import NotificationManager from '../notifications/NotificationManager';

/**
 * Provider wrapper for routes that require Firebase auth — the dashboard,
 * focus pages (login, settings, onboarding), public prompt pages (recording
 * flow), and the login/dev-login surfaces under `(public)`.
 *
 * Lives separately from `ClientProviders` so the heavy Firebase SDK chain
 * (auth + firestore + storage + functions + messaging + analytics —
 * ~200kB gzipped) is NOT loaded on anonymous routes like `/@handle` and the
 * marketing pages. See `specs/data-separation.md` for the role/auth axis
 * this split codifies.
 *
 * Injects the Firebase-backed `AuthPort` adapter via `AuthAdapterScope`.
 * The adapter is a module singleton (`getFirebaseAuthAdapter`), so its
 * `onAuthStateChanged` subscription + state survive this component
 * remounting on cross-route-group navigation — which is what closes the
 * remount race the old per-layout `FirebaseAuthProvider` suffered. (That
 * legacy provider was retired at the end of the auth finalization; every
 * consumer now reads the port via `useAuthState`/`useAuthAdapter`/
 * `useAuthenticatedApi`.)
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getFirebaseAuthAdapter()}>
            {/* NotificationManager registers FCM tokens and reacts to auth
                state — strictly auth-dependent, so it lives INSIDE the scope
                where `useAuthState()` resolves to the Firebase adapter, not
                the root stub. */}
            <NotificationManager />
            {children}
        </AuthAdapterScope>
    );
}
