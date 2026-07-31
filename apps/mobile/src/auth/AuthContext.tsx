import auth, { linkWithPhoneNumber, type FirebaseAuthTypes } from '@react-native-firebase/auth';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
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
 * **AT Protocol is the primary sign-in** (`atproto-login.ts`, web-brokered);
 * phone is the linked secondary. Whichever door the user came through, the
 * session is a Firebase one — the BFF authenticates Firebase ID tokens — so
 * this context owns the same lifecycle either way. The api-client /
 * telephony-client read `auth().currentUser` directly for the bearer token
 * (token handling is a transport concern — never build bearer headers in
 * components).
 *
 * **Phone is not optional to the product, only to the entry point.** A number
 * is what missed-call forwarding is keyed on (spec § 2), what the discovery
 * directory hashes (§ 7), and what makes a voicemail and a later on-domain reply
 * one identity. So two phone paths exist and both matter:
 *
 *   - `startPhoneSignIn` / `confirmCode` — sign in *as* a phone number. Behind a
 *     `__DEV__` disclosure on the login screen; still the flow a phone-first
 *     user would take if that decision is ever revisited.
 *   - `linkPhone` / `confirmLinkPhone` — attach a number to the account you are
 *     already signed into. This is the path an AT-Proto-first user takes, from
 *     Settings, and it is what keeps forwarding reachable for them.
 *
 * Both are two steps: the start call returns a confirmation handle, the user
 * enters the SMS code, and we `confirm` it. The naming mirrors apps/web's
 * AuthPort (`specs/auth-architecture.md` § Auth Methods).
 */

type ConfirmationResult = FirebaseAuthTypes.ConfirmationResult;

interface AuthContextValue {
    user: FirebaseAuthTypes.User | null;
    /** True until the first onAuthStateChanged fires — gates the initial route. */
    initializing: boolean;
    /** Step 1: send the SMS code, returns a confirmation handle for step 2. */
    startPhoneSignIn: (e164: string) => Promise<ConfirmationResult>;
    /** Step 2: confirm the SMS code against the handle from step 1. */
    confirmCode: (confirmation: ConfirmationResult, code: string) => Promise<void>;
    /**
     * Step 1 of attaching a number to the *current* account. Throws if nobody is
     * signed in — this links, it does not sign in.
     */
    linkPhone: (e164: string) => Promise<ConfirmationResult>;
    /** Step 2: confirm the SMS code and complete the link. */
    confirmLinkPhone: (confirmation: ConfirmationResult, code: string) => Promise<void>;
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
            startPhoneSignIn: (e164) => auth().signInWithPhoneNumber(e164),
            confirmCode: async (confirmation, code) => {
                await confirmation.confirm(code);
            },
            linkPhone: (e164) => {
                const current = auth().currentUser;
                if (!current) {
                    // Calling this signed-out would silently fall through to a
                    // phone *sign-in* on some SDK paths, quietly creating a
                    // second account instead of enriching the current one.
                    throw new Error('You must be signed in to add a phone number.');
                }
                // The modular free function, not a `User` method — RNFirebase v23
                // moved linking off the class (`lib/modular/index.d.ts`), and the
                // package re-exports the modular surface from its root entry.
                return linkWithPhoneNumber(current, e164);
            },
            confirmLinkPhone: async (confirmation, code) => {
                await confirmation.confirm(code);
            },
            signOut: () => auth().signOut(),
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
