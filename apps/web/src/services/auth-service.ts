import {
    type Auth,
    type User,
    type ConfirmationResult,
    type RecaptchaVerifier,
    type AuthCredential,
    signInWithPhoneNumber,
    signOut,
    onAuthStateChanged,
    linkWithCredential,
    PhoneAuthProvider,
    signInWithCustomToken,
    sendSignInLinkToEmail,
    isSignInWithEmailLink,
    signInWithEmailLink,
} from '@/lib/firebase/client';

export interface AuthService {
    currentUser: User | null;
    signInWithPhoneNumber(phoneNumber: string, appVerifier: RecaptchaVerifier): Promise<ConfirmationResult>;
    signOut(): Promise<void>;
    onAuthStateChanged(callback: (user: User | null) => void): () => void;
    /** Link a phone credential to an existing account (used by settings/link-phone, NOT by public prompt auth) */
    linkWithCredential(user: User, credential: AuthCredential): Promise<User>;
    signInWithCustomToken(token: string): Promise<User>;
    createPhoneCredential(verificationId: string, verificationCode: string): AuthCredential;
    sendMagicLink(email: string): Promise<void>;
    isSignInWithEmailLink(url: string): boolean;
    signInWithMagicLink(email: string, url: string): Promise<ConfirmationResult | User>;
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

    async signOut(): Promise<void> {
        return signOut(this.auth);
    }

    onAuthStateChanged(callback: (user: User | null) => void): () => void {
        return onAuthStateChanged(this.auth, callback);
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

    async sendMagicLink(email: string): Promise<void> {
        const actionCodeSettings = {
            // URL you want to redirect back to. The domain (www.example.com) for this
            // URL must be in the authorized domains list in the Firebase Console.
            url: window.location.href,
            // This must be true.
            handleCodeInApp: true,
        };
        return sendSignInLinkToEmail(this.auth, email, actionCodeSettings);
    }

    isSignInWithEmailLink(url: string): boolean {
        return isSignInWithEmailLink(this.auth, url);
    }

    async signInWithMagicLink(email: string, url: string): Promise<ConfirmationResult | User> {
        const result = await signInWithEmailLink(this.auth, email, url);
        return result.user;
    }
}
