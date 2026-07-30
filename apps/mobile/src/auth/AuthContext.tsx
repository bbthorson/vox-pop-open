import auth, { type FirebaseAuthTypes } from '@react-native-firebase/auth';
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
 * Firebase phone-auth context (spec § 3 — "Firebase phone auth (kept)").
 *
 * Phone-number auth is the mobile identity: a caller's number resolves to the
 * SAME uid Firebase phone-auth mints on the web (spec § 2), so a voicemail and a
 * later on-domain reply are one identity. This context owns the auth lifecycle;
 * the api-client / telephony-client read `auth().currentUser` directly for the
 * bearer token (token handling is a transport concern — never build bearer
 * headers in components).
 *
 * Phone verification is two steps: `signInWithPhoneNumber` returns a
 * confirmation handle; the user enters the SMS code and we `confirm` it.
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
