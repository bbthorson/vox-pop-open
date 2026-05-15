'use client';

import { FirebaseAuthProvider } from '../auth/FirebaseAuthProvider';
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
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <FirebaseAuthProvider>
            {/* NotificationManager registers FCM tokens and reacts to auth
                state — strictly auth-dependent. */}
            <NotificationManager />
            {children}
        </FirebaseAuthProvider>
    );
}
