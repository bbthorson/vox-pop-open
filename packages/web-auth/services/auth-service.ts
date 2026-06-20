import {
    type Auth,
    type User,
    type ConfirmationResult,
    type RecaptchaVerifier,
    type AuthCredential,
    signInWithPhoneNumber,
    linkWithPhoneNumber,
    signOut,
    onAuthStateChanged,
    onIdTokenChanged,
    linkWithCredential,
    PhoneAuthProvider,
    signInWithCustomToken,
} from '@vox-pop/web-auth/lib/firebase/client';

export interface AuthService {
    currentUser: User | null;
    signInWithPhoneNumber(phoneNumber: string, appVerifier: RecaptchaVerifier): Promise<ConfirmationResult>;
    /** Send OTP and return a ConfirmationResult whose `.confirm()` LINKS (not signs in) the phone to `user`. */
    linkWithPhoneNumber(user: User, phoneNumber: string, appVerifier: RecaptchaVerifier): Promise<ConfirmationResult>;
    signOut(): Promise<void>;
    onAuthStateChanged(callback: (user: User | null) => void): () => void;
    /**
     * Fires on sign-in/out AND on every ID-token refresh (~hourly), unlike
     * `onAuthStateChanged`. Used to keep the server `__session` cookie in
     * sync with the rotating Firebase ID token.
     */
    onIdTokenChanged(callback: (user: User | null) => void): () => void;
    /** Link a phone credential to an existing account (used by settings/link-phone, NOT by public prompt auth) */
    linkWithCredential(user: User, credential: AuthCredential): Promise<User>;
    signInWithCustomToken(token: string): Promise<User>;
    createPhoneCredential(verificationId: string, verificationCode: string): AuthCredential;
}

export class FirebaseAuthService implements AuthService {
    private auth: Auth;

    constructor(auth: Auth) {
        this.auth = auth;
    }

    get currentUser(): User | null {
        return this.auth.currentUser;
    }

    async signInWithPhoneNumber(phoneNumber: string, appVerifier: RecaptchaVerifier): Promise<ConfirmationResult> {
        return signInWithPhoneNumber(this.auth, phoneNumber, appVerifier);
    }

    async linkWithPhoneNumber(user: User, phoneNumber: string, appVerifier: RecaptchaVerifier): Promise<ConfirmationResult> {
        return linkWithPhoneNumber(user, phoneNumber, appVerifier);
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

    async linkWithCredential(user: User, credential: AuthCredential): Promise<User> {
        const result = await linkWithCredential(user, credential);
        return result.user;
    }

    async signInWithCustomToken(token: string): Promise<User> {
        const result = await signInWithCustomToken(this.auth, token);
        return result.user;
    }

    createPhoneCredential(verificationId: string, verificationCode: string): AuthCredential {
        return PhoneAuthProvider.credential(verificationId, verificationCode);
    }
}
