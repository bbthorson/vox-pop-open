'use client';

import { AuthAdapterScope } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { getFirebaseAuthAdapter } from '@vox-pop/web-auth/lib/auth/firebase-adapter-instance';

/**
 * Provider wrapper for the reply-capture route (`/@handle/promptId`), the one
 * surface in apps/public that authenticates — responders verify a phone via
 * Firebase phone-OTP before their reply is attributed.
 *
 * Wrapped ONLY by the prompt route's layout so the heavy Firebase SDK chain
 * (~200kB gzipped) is NOT loaded on the anonymous profile route (`/@handle`)
 * or the RSS/oEmbed endpoints. Injects the Firebase-backed `AuthPort` adapter,
 * a module singleton whose `onAuthStateChanged` subscription survives this
 * component remounting on navigation.
 *
 * Unlike apps/web's AuthenticatedProviders, this one omits NotificationManager
 * — FCM push registration is a creator-dashboard concern, irrelevant to the
 * responder capture flow.
 */
export default function AuthenticatedProviders({ children }: { children: React.ReactNode }) {
    return (
        <AuthAdapterScope adapter={getFirebaseAuthAdapter()}>
            {children}
        </AuthAdapterScope>
    );
}
