import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { disableDevice as disablePushDevice, hasStoredToken } from '@/services/push';
import { API_URL } from '@/config/app';
import { getDb } from '@/db';
import { claimLocalData } from '@/db/account-scope';
import { queryClient } from '@/lib/query-client';
import { clearSignedAudioUrlCache } from '@/services/inbox';
import { clearPromptDraft } from '@/services/prompt-draft';
import {
    clearSession,
    loadSession,
    peekRefreshToken,
    peekSession,
    setAccountChangeHandler,
    subscribeToSession,
    updateSessionUser,
    type SessionUser,
} from './session-store';

// Registered at import, so it is in place before `AuthProvider`'s first
// `loadSession()`. A different account's session empties the local database,
// in-memory caches, and any unpublished prompt draft before anything can render
// or sync from them; see `db/account-scope.ts` for why.
setAccountChangeHandler((uid) => {
    if (claimLocalData(getDb(), uid) === 'wiped') {
        queryClient.clear();
        clearSignedAudioUrlCache();
        void clearPromptDraft();
    }
});

/**
 * Session lifecycle for the app.
 *
 * **AT Protocol OAuth is the ONLY sign-in method** (`atproto-login.ts`,
 * web-brokered). What the app holds afterwards is the session JWT pair the BFF
 * issued — the same credential every other Vox Pop client carries since
 * collapse phase 3c. `api-client` / `telephony-client` read it from
 * `session-store` for the bearer, which also renews it when it is near expiry
 * (token handling is a transport concern — never build bearer headers in
 * components).
 *
 * The device holds no other identity provider: the user id is the BFF's
 * `users` row key, and nothing here needs a native auth SDK — which is also
 * what keeps every module importing `apiClient` testable under vitest. See
 * `docs/mobile-identity-cutover.md` for the history.
 *
 * **Phone is not a sign-in method.** There is no phone sign-in on the login
 * screen, not even behind `__DEV__`.
 *
 * **Phone itself is not optional to the product, only as an entry point.** A
 * number is what missed-call forwarding is keyed on (spec § 2), what the
 * discovery directory hashes (§ 7), and what makes a voicemail and a later
 * on-domain reply one identity. So `linkPhone` / `confirmLinkPhone` remain —
 * attaching a number to the account you are already in, from Settings — calling
 * the BFF's Twilio Verify endpoints. Same two steps, same naming as apps/web's
 * AuthPort (`specs/auth-architecture.md` § Auth Methods); the confirmation
 * "handle" is just the E.164 number, because Twilio Verify keys its check on
 * that.
 */

interface AuthContextValue {
    user: SessionUser | null;
    /** True until the persisted session has been read — gates the initial route. */
    initializing: boolean;
    /**
     * Step 1 of attaching a number to the *current* account: ask the BFF to
     * text a code. Returns the confirmation handle for step 2. Throws if nobody
     * is signed in — this links, it does not sign in.
     */
    linkPhone: (e164: string) => Promise<string>;
    /** Step 2: confirm the SMS code and complete the link. */
    confirmLinkPhone: (confirmationId: string, code: string) => Promise<void>;
    signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    // Seeded from the in-memory cache so a remount inside one app run doesn't
    // flash the signed-out state before the effect below re-reads it.
    const [user, setUser] = useState<SessionUser | null>(() => peekSession()?.user ?? null);
    const [initializing, setInitializing] = useState(true);

    useEffect(() => {
        // Subscribe BEFORE the load so a 401 that clears the session mid-load
        // can't be missed. `loadSession` is idempotent and emits on completion.
        const unsub = subscribeToSession((session) => setUser(session?.user ?? null));
        void loadSession().finally(() => setInitializing(false));
        return unsub;
    }, []);

    const value = useMemo<AuthContextValue>(
        () => ({
            user,
            initializing,
            linkPhone: async (e164) => {
                if (!peekSession()) {
                    // Linking without a session must never turn into a phone
                    // *sign-in* that quietly creates a second account. The
                    // BFF endpoint is `requireAuth`-gated so it cannot, but
                    // failing here gives a better message than a bare 401.
                    throw new Error('You must be signed in to add a phone number.');
                }
                await apiClient.post('/auth/otp/send', { phoneNumber: e164 });
                // Twilio Verify keys its check on the number itself, so the
                // number IS the handle — no opaque verificationId to carry.
                return e164;
            },
            confirmLinkPhone: async (confirmationId, code) => {
                // `/link`, never `/verify`: verify signs you in AS the number,
                // which for a signed-in user adding a second credential would
                // replace the session they are trying to enrich.
                await apiClient.post('/auth/otp/link', { phoneNumber: confirmationId, code });
                // Write the number into the local session rather than refetching
                // the profile: `GET /users/me` answers with the PII-stripped
                // `ProfileView`, so the number would not come back. The link
                // response is the only place the client ever learns it — the
                // same trade `HttpOtpAuthAdapter` makes on web.
                await updateSessionUser({ phoneNumber: confirmationId });
            },
            /**
             * Deregister this device, then end the session server-side.
             *
             * Order is load-bearing. `POST /notifications/disable-device` is
             * `requireAuth`-ed and the clients read their bearer from the
             * session store, so a disable after the session is cleared is a
             * guaranteed 401 — and the token would stay on the list, leaving the
             * phone buzzing about voicemails for an account nobody here is
             * signed into any more.
             *
             * The revoke kills the refresh **family**, which is what actually
             * ends the session: with the family gone the 15-minute access token
             * is the longest anything can survive. It goes through
             * `POST /auth/session/revoke` rather than the old
             * `POST /auth/otp/revoke` because the credential changed — that
             * route destroyed an opaque `vps_` record and no-opped on anything
             * else, so against a JWT session it was a round trip that silently
             * did nothing. Collapse phase 4 deleted it along with `vps_`.
             *
             * It is also a plain `fetch` rather than an `apiClient` call: the
             * refresh token is not a bearer, it goes in the body, and routing it
             * through the authenticated client would attach the access token as
             * well and invite exactly the confusion the two-credential split
             * exists to prevent.
             *
             * Both calls are best-effort, and deliberately not a reason to keep
             * someone signed in: a failure costs stale notifications or a
             * server-side session that ages out on its own, while a failed
             * sign-out costs them the ability to leave. The local clear happens
             * regardless.
             */
            signOut: async () => {
                try {
                    if (await hasStoredToken()) await disablePushDevice();
                } catch (error) {
                    console.warn('[auth] could not deregister push device on sign-out', error);
                }

                const refreshToken = peekRefreshToken();
                if (refreshToken) {
                    try {
                        await fetch(`${API_URL}/api/v1/auth/session/revoke`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ refreshToken }),
                        });
                    } catch (error) {
                        console.warn('[auth] could not revoke session server-side', error);
                    }
                }

                clearSignedAudioUrlCache();
                void clearPromptDraft();
                await clearSession();
            },
        }),
        [user, initializing],
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
    return ctx;
}
