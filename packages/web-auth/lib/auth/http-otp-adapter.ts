/**
 * HttpOtpAuthAdapter — lightweight AuthPort adapter using HTTP REST endpoints.
 *
 * Implements AuthPort without importing the Firebase Web SDK (~200kB saving).
 * Communicates directly with the Vox Pop BFF (/api/v1/auth/otp/send and /verify).
 *
 * Bot mitigation is the BFF's job here: per-IP and per-phone-number rate limits
 * plus an optional Cloudflare Turnstile check, all server-side. There is no
 * reCAPTCHA challenge on any surface any more — the port dropped
 * `getRecaptchaVerifier()` when Firebase phone auth was removed from apps/web
 * and apps/mobile.
 */

import { api, ApiError } from '@vox-pop/web-api/client';
import {
    ok,
    err,
    AuthStateSchema,
    type AuthPort,
    type AuthState,
    type AuthError,
    type SignInOptions,
    type SignInResult,
    type ConfirmSignInOptions,
    type Result,
} from '../../ports/auth-port';
import type { SendOtpResponse, VerifyOtpResponse } from '@vox-pop/shared';

const SIGNED_OUT: AuthState = { status: 'signed-out' };
const STORAGE_KEY_TOKEN = 'voxpop_http_session_token';
const STORAGE_KEY_USER = 'voxpop_http_session_user';

/** The signed-in half of `AuthState`, i.e. what the port calls a "user". */
type PortUser = Extract<AuthState, { status: 'signed-in' }>['user'];

/**
 * Map the BFF's self-profile onto the port's canonical user shape.
 *
 * The BFF names the id field `id`; the port names it `uid`. Storing the profile
 * verbatim (as this adapter used to) left `user.uid === undefined` everywhere
 * downstream — `PublicPrompt`'s `AuthProvider`, `ReplyDot`'s live
 * `authService.currentUser`, the reply storage path. Nothing threw, because the
 * old code cast its way past the type error; it just carried `undefined` around
 * as an identity.
 */
function toPortUser(profile: VerifyOtpResponse['user']): PortUser {
    return {
        uid: profile.id,
        phoneNumber: profile.phoneNumber ?? null,
    };
}

/**
 * Classify a failed BFF call into a typed `AuthError`.
 *
 * Every failure used to collapse into `invalid-credential`, so a rate-limited
 * send ("try again in an hour") and a genuinely malformed number rendered the
 * same "that phone number doesn't look right" copy — advice that cannot resolve
 * either. `ApiError.status` is the only signal available (the client throws away
 * the error body's `code`), and it's enough for the distinction that matters.
 */
function classifyOtpError(error: unknown, which: 'phone' | 'code'): AuthError {
    if (error instanceof ApiError) {
        if (error.status === 429) return { code: 'rate-limited' };
        // 400 is the BFF's answer for a bad number, a failed captcha, a wrong or
        // expired code, and an upstream Twilio rejection. Treat it as "the
        // credential the user just typed didn't work" — the only one of those
        // they can act on.
        if (error.status === 400) return { code: 'invalid-credential', which };
        return { code: 'internal-error', cause: `${error.status}: ${error.message}` };
    }
    // Network failure, CORS, JSON parse — not the user's credential.
    return {
        code: 'internal-error',
        cause: error instanceof Error ? error.message : String(error),
    };
}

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
                    // Validate rather than trust: localStorage is user-writable,
                    // and sessions persisted by the pre-fix build hold the BFF's
                    // `{ id, ... }` profile rather than the port's
                    // `{ uid, phoneNumber }`. A bad blob signs the user out
                    // (they re-OTP) instead of poisoning every consumer with a
                    // user whose `uid` is `undefined`.
                    const parsed = AuthStateSchema.safeParse({
                        status: 'signed-in',
                        user: JSON.parse(savedUser),
                    });
                    if (parsed.success) {
                        this.sessionToken = savedToken;
                        this.state = parsed.data;
                    } else {
                        this.clearPersistedSession();
                    }
                }
            } catch {
                // Unparseable JSON / storage disabled — start signed out.
                this.clearPersistedSession();
            }
        }
    }

    private clearPersistedSession() {
        if (typeof window === 'undefined') return;
        try {
            localStorage.removeItem(STORAGE_KEY_TOKEN);
            localStorage.removeItem(STORAGE_KEY_USER);
        } catch {
            // ignore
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

    async signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        if (opts.method !== 'phone-otp') {
            return err({ code: 'internal-error', cause: 'Only phone OTP is supported' });
        }

        try {
            const data = await api.postData<SendOtpResponse>('/auth/otp/send', {
                phoneNumber: opts.phoneNumber,
                captchaToken: opts.captchaToken,
            });

            // The BFF echoes the number back; it doubles as the handle
            // `confirmSignIn` posts to `/auth/otp/verify`.
            return ok({ method: 'phone-otp', confirmationId: data.phoneNumber });
        } catch (error) {
            return err(classifyOtpError(error, 'phone'));
        }
    }

    async confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        try {
            const data = await api.postData<VerifyOtpResponse>('/auth/otp/verify', {
                phoneNumber: opts.confirmationId,
                code: opts.code,
            });

            const user = toPortUser(data.user);
            this.sessionToken = data.sessionToken;

            if (typeof window !== 'undefined') {
                try {
                    localStorage.setItem(STORAGE_KEY_TOKEN, data.sessionToken);
                    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(user));
                } catch {
                    // ignore storage quota issues
                }
            }

            this.setState({ status: 'signed-in', user });
            return ok(undefined);
        } catch (error) {
            return err(classifyOtpError(error, 'code'));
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
        this.clearPersistedSession();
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
