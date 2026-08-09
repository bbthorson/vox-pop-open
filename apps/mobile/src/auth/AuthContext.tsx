import auth, { type FirebaseAuthTypes } from '@react-native-firebase/auth';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { disableDevice as disablePushDevice, hasStoredToken } from '@/services/push';
import { connectDevAuthEmulator } from './dev-login';

/*
 * Emulator wiring runs at module scope, not inside the provider, because the
 * native SDKs want it configured before the auth instance is otherwise used —
 * and the provider's effect registers `onAuthStateChanged`, which is exactly
 * such a use. A no-op unless EXPO_PUBLIC_USE_FIREBASE_EMULATOR=true.
 */
connectDevAuthEmulator();

/**
 * Firebase auth lifecycle for the app.
 *
 * **AT Protocol OAuth is the ONLY sign-in method** (`atproto-login.ts`,
 * web-brokered). Firebase here is the *session*, not the door: the OAuth
 * handoff ends in `signInWithCustomToken`, and the resulting ID token is what
 * the BFF authenticates. The api-client / telephony-client read
 * `auth().currentUser` directly for the bearer token (token handling is a
 * transport concern — never build bearer headers in components).
 *
 * **Firebase phone auth is gone.** `startPhoneSignIn` / `confirmCode` used to
 * sit behind a `__DEV__` disclosure on the login screen so a phone-first user
 * could sign in as a number; that is no longer a supported way in, and the
 * methods were removed rather than left dark.
 *
 * **Phone itself is not optional to the product, only as an entry point.** A
 * number is what missed-call forwarding is keyed on (spec § 2), what the
 * discovery directory hashes (§ 7), and what makes a voicemail and a later
 * on-domain reply one identity. So `linkPhone` / `confirmLinkPhone` remain —
 * attaching a number to the account you are already in, from Settings — but
 * they now call the BFF's Twilio Verify endpoints instead of Firebase's
 * `linkWithPhoneNumber`, which needed the phone-auth SDK and a reCAPTCHA
 * challenge. Same two steps, same naming as apps/web's AuthPort
 * (`specs/auth-architecture.md` § Auth Methods); the confirmation "handle" is
 * now just the E.164 number, because Twilio Verify keys its check on that.
 */

interface AuthContextValue {
    user: FirebaseAuthTypes.User | null;
    /** True until the first onAuthStateChanged fires — gates the initial route. */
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
    const [user, setUser] = useState<FirebaseAuthTypes.User | null>(null);
    const [initializing, setInitializing] = useState(true);

    useEffect(() => {
        const unsub = auth().onAuthStateChanged((next) => {
            setUser(next);
            setInitializing(false);
        });
        return unsub;
    }, []);

    const value = useMemo<AuthContextValue>(
        () => ({
            user,
            initializing,
            linkPhone: async (e164) => {
                if (!auth().currentUser) {
                    // The old Firebase path would silently fall through to a
                    // phone *sign-in* on some SDK routes, quietly creating a
                    // second account instead of enriching the current one. The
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
                // The bind happened server-side on the Firebase Auth record, so
                // the local `User` still reports the old number. Reload pulls
                // the updated profile and fires the state listener above.
                await auth().currentUser?.reload();
                setUser(auth().currentUser);
            },
            /**
             * Deregister this device before the session goes away.
             *
             * Order is load-bearing: `POST /notifications/disable-token` is
             * `requireAuth`-ed and `apiClient` reads its bearer from
             * `auth().currentUser`, so a disable after `signOut()` is a
             * guaranteed 401 — and the token would stay on the list, leaving
             * the phone buzzing about voicemails for an account nobody here is
             * signed into any more.
             *
             * Best-effort, and deliberately not a reason to keep someone signed
             * in: a failure here (offline, a rolled token) costs stale
             * notifications, while a failed sign-out costs them the ability to
             * leave. The next sign-in reconciles the list either way — see the
             * sync effect in `use-push-notifications.ts`.
             *
             * Gated on there being a token to remove so the overwhelmingly
             * common case — someone who never turned notifications on — does
             * not pay a network round trip on the way out.
             */
            signOut: async () => {
                try {
                    if (await hasStoredToken()) await disablePushDevice();
                } catch (error) {
                    console.warn('[auth] could not deregister push token on sign-out', error);
                }
                await auth().signOut();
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
