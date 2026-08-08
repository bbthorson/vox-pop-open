import {
    type Auth,
    type User,
    signOut,
    onAuthStateChanged,
    onIdTokenChanged,
    signInWithCustomToken,
} from '@vox-pop/web-auth/lib/firebase/client';

/**
 * The Firebase surface the adapter needs.
 *
 * **No phone auth here.** `signInWithPhoneNumber` / `linkWithPhoneNumber` were
 * removed when AT Protocol OAuth became the only sign-in method on apps/web;
 * phone verification runs through the BFF's Twilio Verify endpoints and needs
 * no Firebase SDK at all. What remains is session plumbing: the custom-token
 * exchange that completes OAuth, the state listeners, and sign-out.
 */
export interface AuthService {
    currentUser: User | null;
    signOut(): Promise<void>;
    onAuthStateChanged(callback: (user: User | null) => void): () => void;
    /**
     * Fires on sign-in/out AND on every ID-token refresh (~hourly), unlike
     * `onAuthStateChanged`. Used to keep the server `__session` cookie in
     * sync with the rotating Firebase ID token.
     */
    onIdTokenChanged(callback: (user: User | null) => void): () => void;
    signInWithCustomToken(token: string): Promise<User>;
}

export class FirebaseAuthService implements AuthService {
    private auth: Auth;

    constructor(auth: Auth) {
        this.auth = auth;
    }

    get currentUser(): User | null {
        return this.auth.currentUser;
    }

    async signOut(): Promise<void> {
        return signOut(this.auth);
    }

    onAuthStateChanged(callback: (user: User | null) => void): () => void {
        return onAuthStateChanged(this.auth, callback);
    }

    onIdTokenChanged(callback: (user: User | null) => void): () => void {
        return onIdTokenChanged(this.auth, callback);
    }


    async signInWithCustomToken(token: string): Promise<User> {
        const result = await signInWithCustomToken(this.auth, token);
        return result.user;
    }

}
