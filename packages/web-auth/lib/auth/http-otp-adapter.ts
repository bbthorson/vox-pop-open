/**
 * HttpOtpAuthAdapter — lightweight AuthPort adapter using HTTP REST endpoints.
 *
 * Implements AuthPort without importing the Firebase Web SDK (~200kB saving).
 * Communicates directly with the Vox Pop BFF (/api/v1/auth/otp/send and /verify).
 */

import { api } from '@vox-pop/web-api/client';
import {
    ok,
    err,
    type AuthPort,
    type AuthState,
    type AuthError,
    type RecaptchaVerifierLike,
    type SignInOptions,
    type SignInResult,
    type ConfirmSignInOptions,
    type LinkPhoneOptions,
    type ConfirmLinkPhoneOptions,
    type Result,
} from '../../ports/auth-port';
import type { SendOtpResponse, VerifyOtpResponse } from '@vox-pop/shared';

const SIGNED_OUT: AuthState = { status: 'signed-out' };
const STORAGE_KEY_TOKEN = 'voxpop_http_session_token';
const STORAGE_KEY_USER = 'voxpop_http_session_user';

export class HttpOtpAuthAdapter implements AuthPort {
    private state: AuthState = SIGNED_OUT;
    private sessionToken: string | null = null;
    private listeners = new Set<(state: AuthState) => void>();

    constructor() {
        if (typeof window !== 'undefined') {
            try {
                const savedToken = localStorage.getItem(STORAGE_KEY_TOKEN);
                const savedUser = localStorage.getItem(STORAGE_KEY_USER);
                if (savedToken && savedUser) {
                    this.sessionToken = savedToken;
                    this.state = {
                        status: 'signed-in',
                        user: JSON.parse(savedUser),
                    };
                }
            } catch {
                // ignore parsing errors
            }
        }
    }

    private setState(nextState: AuthState) {
        this.state = nextState;
        this.listeners.forEach((cb) => cb(this.state));
    }

    subscribe(callback: (state: AuthState) => void): () => void {
        this.listeners.add(callback);
        callback(this.state);
        return () => {
            this.listeners.delete(callback);
        };
    }

    getState(): AuthState {
        return this.state;
    }

    async whenReady(): Promise<Result<AuthState, AuthError>> {
        return ok(this.state);
    }

    async getToken(): Promise<Result<string, AuthError>> {
        if (this.sessionToken) {
            return ok(this.sessionToken);
        }
        return err({ code: 'not-signed-in' });
    }

    async getRecaptchaVerifier(): Promise<Result<RecaptchaVerifierLike, AuthError>> {
        return err({ code: 'internal-error', cause: 'Recaptcha enterprise verifier not required for HTTP OTP' });
    }

    async signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        if (opts.method !== 'firebase-phone') {
            return err({ code: 'internal-error', cause: 'Only phone OTP is supported' });
        }

        try {
            const data = await api.postData<SendOtpResponse>('/auth/otp/send', {
                phoneNumber: opts.phoneNumber,
                captchaToken: opts.captchaToken,
            });

            return ok({ method: 'firebase-phone', confirmationId: data.phoneNumber });
        } catch {
            return err({ code: 'invalid-credential', which: 'phone' });
        }
    }

    async confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        try {
            const data = await api.postData<VerifyOtpResponse>('/auth/otp/verify', {
                phoneNumber: opts.confirmationId,
                code: opts.code,
            });

            this.sessionToken = data.sessionToken;
            const userProfile = data.user;

            if (typeof window !== 'undefined' && this.sessionToken) {
                try {
                    localStorage.setItem(STORAGE_KEY_TOKEN, this.sessionToken);
                    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
                } catch {
                    // ignore storage quota issues
                }
            }

            this.setState({
                status: 'signed-in',
                user: userProfile as unknown as AuthState extends { status: 'signed-in'; user: infer U } ? U : never,
            });
            return ok(undefined);
        } catch {
            return err({ code: 'invalid-credential', which: 'code' });
        }
    }

    async linkPhone(): Promise<Result<{ confirmationId: string }, AuthError>> {
        return err({ code: 'internal-error', cause: 'Link phone not supported in public capture mode' });
    }

    async confirmLinkPhone(): Promise<Result<void, AuthError>> {
        return err({ code: 'internal-error', cause: 'Confirm link phone not supported in public capture mode' });
    }

    async signOut(): Promise<Result<void, AuthError>> {
        this.sessionToken = null;
        if (typeof window !== 'undefined') {
            try {
                localStorage.removeItem(STORAGE_KEY_TOKEN);
                localStorage.removeItem(STORAGE_KEY_USER);
            } catch {
                // ignore
            }
        }
        this.setState(SIGNED_OUT);
        return ok(undefined);
    }
}

let instance: HttpOtpAuthAdapter | null = null;

export function getHttpOtpAdapter(): AuthPort {
    if (!instance) {
        instance = new HttpOtpAuthAdapter();
    }
    return instance;
}
