'use client';

import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getSessionTokenAdapter } from '@vox-pop/web-auth/lib/auth/session-token-adapter';
import NotificationManager from '../notifications/NotificationManager';

/**
 * Provider wrapper for routes that require an authenticated viewer — the
 * dashboard, focus pages (settings, onboarding), and the login surfaces.
 *
 * Injects the opaque-session `AuthPort` adapter via `AuthAdapterScope`.
 *
 * ## No Firebase here any more (identity phase 1)
 *
 * This used to inject `getFirebaseAuthAdapter()`, which pulled the Firebase
 * client SDK into every authenticated route. Sign-in is now completed
 * server-side by the AT Protocol callback; `SessionTokenAuthAdapter` reads the
 * session credential from a cookie and needs no SDK at all. The
 * `firebase/auth` chunk is simply gone from this path.
 *
 * (That credential was the opaque `vps_` bearer when this was written and is
 * the session JWT pair since credential collapse phase 3c — see
 * `specs/auth-credential-collapse.md`. The adapter's shape did not change.)
 *
 * `firebase/app` + `firebase/messaging` remain reachable via
 * `NotificationManager` — FCM's `getToken`/`onMessage` genuinely require them,
 * and they never depended on Firebase *Auth*.
 *
 * The adapter is still a module singleton (`getSessionTokenAdapter`), so its
 * state and its one boot-time `/users/me` identity fetch survive this component
 * remounting on cross-route-group navigation — the remount race the old
 * per-layout `FirebaseAuthProvider` suffered.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getSessionTokenAdapter()}>
            {/* NotificationManager registers FCM tokens and reacts to auth
                state — strictly auth-dependent, so it lives INSIDE the scope
                where `useAuthState()` resolves to the real adapter, not the
                root stub. */}
            <NotificationManager />
            {children}
        </AuthAdapterScope>
    );
}
