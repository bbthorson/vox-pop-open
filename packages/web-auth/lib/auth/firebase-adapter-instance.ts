/**
 * Concrete client-side wiring for the `FirebaseAuthAdapter`.
 *
 * Step 6 of `specs/drafts/auth-finalization-plan.md` — the "assembled by
 * the provider" piece the Step 2 adapter header deferred. It pairs the
 * pure adapter with its real Firebase dependencies (the live
 * `FirebaseAuthService` + the `initRecaptchaVerifier` factory).
 *
 * ## Singleton, by design
 *
 * `getFirebaseAuthAdapter()` returns one shared instance. That's what
 * lets the adapter's `onAuthStateChanged` subscription + state survive
 * the cross-route-group remount: `<AuthAdapterScope>` may remount on
 * navigation, but it re-reads the same instance, so auth state doesn't
 * reset. (See `components/auth/auth-adapter-scope.tsx`.)
 *
 * ## SSR / no-Firebase fallback
 *
 * On the server (or if Firebase failed to initialize) there's no live
 * `Auth` instance to attach a listener to, so we hand back the
 * Firebase-free `stubAuthAdapter`. The real adapter is constructed lazily
 * on the client, on first use. The provided adapter is a context value,
 * not rendered output, so the server→client swap causes no hydration
 * mismatch — and in this step nothing reads it yet anyway.
 *
 * ## SDK-chunk boundary
 *
 * This module imports `@/lib/firebase/client` at the top, so it pulls the
 * Firebase SDK into whatever imports IT. Only `AuthenticatedProviders`
 * does (an authenticated-only path that already loads Firebase), so the
 * ~200kB anonymous-route savings (PR #397) are preserved. Do not import
 * this module from any anonymous-route-reachable code.
 */

import { auth as firebaseAuth, getRecaptchaEnterpriseReady } from '@vox-pop/web-auth/lib/firebase/client';
import { FirebaseAuthService } from '@vox-pop/web-auth/services/auth-service';
import { initRecaptchaVerifier } from '@vox-pop/web-auth/lib/auth/recaptcha-init';
import { FirebaseAuthAdapter, type SessionSync } from '@vox-pop/web-auth/lib/auth/firebase-adapter';
import { stubAuthAdapter } from '@vox-pop/web-auth/lib/auth/stub-adapter';
import { createAuthenticatedApi } from '@vox-pop/web-api/authenticated-client';
import { api } from '@vox-pop/web-api/client';
import type { Auth } from '@vox-pop/web-auth/lib/firebase/client';
import type { AuthPort } from '@vox-pop/web-auth/ports/auth-port';

let instance: AuthPort | null = null;

/**
 * Server `__session` cookie lifecycle, wired exactly as the retired
 * `FirebaseAuthProvider` did:
 *   - `refresh` → `POST /auth/session` with the current ID token (the
 *     server mints the httpOnly cookie from the Bearer). Uses an
 *     authenticated client backed by the live `currentUser.getIdToken`.
 *   - `clear` → `DELETE /auth/session` (the cookie itself authorizes its
 *     own deletion; same-origin `api`).
 * Both `/auth/session` paths are same-origin (SAME_ORIGIN_PATHS carve-out
 * in `lib/api/client.ts`), so no `CORE_API_BASE_URL` rewrite applies.
 */
function createSessionSync(auth: Auth): SessionSync {
    const authedApi = createAuthenticatedApi({
        getToken: async (forceRefresh) => {
            const user = auth.currentUser;
            return user ? user.getIdToken(forceRefresh) : null;
        },
    });
    return {
        refresh: async () => {
            await authedApi.post('/auth/session');
        },
        clear: async () => {
            await api.delete('/auth/session');
        },
    };
}

/**
 * The shared Firebase-backed `AuthPort`. Constructed once on the client;
 * falls back to the stub on the server or when Firebase is unavailable.
 */
export function getFirebaseAuthAdapter(): AuthPort {
    // No window / no initialized Firebase Auth → nothing to listen to.
    if (typeof window === 'undefined' || !firebaseAuth) {
        return stubAuthAdapter;
    }
    if (!instance) {
        const auth = firebaseAuth;
        instance = new FirebaseAuthAdapter({
            authService: new FirebaseAuthService(auth),
            createRecaptchaVerifier: () => initRecaptchaVerifier(auth),
            getRecaptchaEnterpriseReady,
            sessionSync: createSessionSync(auth),
        });
    }
    return instance;
}
