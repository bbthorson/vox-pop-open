'use client';

import { FirebaseAuthProvider } from '../auth/FirebaseAuthProvider';
import { AuthAdapterScope } from '../auth/auth-adapter-scope';
import { getFirebaseAuthAdapter } from '@/lib/auth/firebase-adapter-instance';
import NotificationManager from '../notifications/NotificationManager';

/**
 * Provider wrapper for routes that require Firebase auth — the dashboard,
 * focus pages (login, settings, onboarding), public prompt pages (recording
 * flow), and the login/dev-login/auth-linking surfaces under `(public)`.
 *
 * Lives separately from `ClientProviders` so the heavy Firebase SDK chain
 * (auth + firestore + storage + functions + messaging + analytics —
 * ~200kB gzipped) is NOT loaded on anonymous routes like `/@handle` and the
 * marketing pages. See `specs/data-separation.md` for the role/auth axis
 * this split codifies.
 *
 * Anything that depends on `useAuth()`'s real values (vs. the stub returned
 * when no provider is mounted) belongs in here. Anything provider-agnostic
 * stays in `ClientProviders` so it's available globally.
 *
 * Also injects the Firebase-backed `AuthPort` adapter via `AuthAdapterScope`
 * (Step 6 of the auth finalization). This runs alongside the legacy
 * `FirebaseAuthProvider` for now — the legacy `useAuth()` surface stays the
 * contract every current consumer reads from; `useAuthAdapter()` is the new
 * seam they migrate onto incrementally (Phase C). The adapter is a module
 * singleton, so its state survives this component remounting on navigation.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <FirebaseAuthProvider>
            <AuthAdapterScope adapter={getFirebaseAuthAdapter()}>
                {/* NotificationManager registers FCM tokens and reacts to auth
                    state — strictly auth-dependent, so it lives INSIDE the
                    scope: once it migrates to useAuthAdapter() (Phase C) it
                    must resolve to the Firebase adapter, not the root stub. */}
                <NotificationManager />
                {children}
            </AuthAdapterScope>
        </FirebaseAuthProvider>
    );
}
