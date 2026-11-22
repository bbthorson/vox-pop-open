'use client';

import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getSessionTokenAdapter } from '@vox-pop/web-auth/lib/auth/session-token-adapter';
import NotificationManager from '../notifications/NotificationManager';
import RememberSignedInAccount from '../features/user/RememberSignedInAccount';

/**
 * Provider wrapper for routes that require an authenticated viewer — the
 * dashboard, focus pages (settings, onboarding), and the login surfaces.
 *
 * Injects the opaque-session `AuthPort` adapter via `AuthAdapterScope`.
 *
 * ## No auth SDK
 *
 * Sign-in is completed server-side (AT Protocol callback, or phone OTP through
 * the BFF); `SessionTokenAuthAdapter` reads the BFF-issued session JWT pair
 * from a cookie and needs no client SDK at all.
 *
 * The adapter is a module singleton (`getSessionTokenAdapter`), so its state
 * and its one boot-time `/users/me` identity fetch survive this component
 * remounting on cross-route-group navigation — otherwise auth state would
 * reset on every route-group change.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getSessionTokenAdapter()}>
            {/* NotificationManager syncs the app badge and reacts to auth
                state — strictly auth-dependent, so it lives INSIDE the scope
                where `useAuthState()` resolves to the real adapter, not the
                root stub. */}
            <NotificationManager />
            {/* Stores the account an AT Protocol sign-in just completed for, as
                a one-tap card on /login. Reads a cookie, not auth state. */}
            <RememberSignedInAccount />
            {children}
        </AuthAdapterScope>
    );
}
