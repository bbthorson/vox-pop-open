/**
 * SessionTokenAuthAdapter — the `AuthPort` apps/web creators run on, backed by
 * the opaque `vps_` bearer the server issues at login.
 *
 * This is what takes the Firebase client SDK out of apps/web's browser bundle
 * (identity phase 1). It imports no Firebase surface at all: the credential is
 * minted server-side by the AT Protocol callback (`lib/auth/server-login.ts`),
 * handed over in the readable `vp_browser_token` cookie, and presented back to
 * the BFF as `Authorization: Bearer`. `sessionVerifier` resolves it by
 * server-side record lookup, so every `requireAuth` route already accepts it —
 * responders on apps/public have carried the same credential since #820.
 *
 * ## Why a cookie rather than localStorage
 *
 * apps/public's `HttpOtpAuthAdapter` persists its token in `localStorage`
 * because it receives it in a JSON response it can read. Here the credential is
 * produced during a **server-side redirect**, where there is no JS to run — a
 * cookie is the only thing the server can hand the browser directly. Keeping it
 * in the cookie (rather than copying to `localStorage` on boot) also means one
 * owner of the value and one expiry, so signing out in one tab is not silently
 * undone by a stale copy in another.
 *
 * It is deliberately NOT HttpOnly: this adapter has to read it to build the
 * Authorization header. The HttpOnly credential is the separate `__session`
 * cookie, which only RSC ever verifies.
 *
 * ## Identity resolution
 *
 * The token is opaque, so it carries no uid — unlike a Firebase ID token, there
 * is nothing to decode. Identity comes from `GET /users/me`, which the adapter
 * fetches once on construction. That is also the endpoint that answers whether
 * the token is still valid, so it doubles as the boot-time session check.
 */

import { api, ApiError } from '@vox-pop/web-api/client';
import {
    ok,
    err,
    type AuthPort,
    type AuthState,
    type AuthError,
    type SignInOptions,
    type SignInResult,
    type ConfirmSignInOptions,
    type LinkPhoneOptions,
    type ConfirmLinkPhoneOptions,
    type Result,
} from '../../ports/auth-port';

const SIGNED_OUT: AuthState = { status: 'signed-out' };
const HYDRATING: AuthState = { status: 'hydrating' };

/**
 * Must match `BROWSER_TOKEN_COOKIE_NAME` in
 * `apps/web/src/lib/auth/server-login.ts`. Duplicated rather than imported
 * because this package must not depend on the app that consumes it.
 */
export const BROWSER_TOKEN_COOKIE = 'vp_browser_token';

/** The signed-in half of `AuthState`. */
type PortUser = Extract<AuthState, { status: 'signed-in' }>['user'];

/** Self-profile fields this adapter needs; the endpoint returns far more. */
interface SelfProfile {
    id: string;
    phoneNumber?: string | null;
}

function readCookie(name: string): string | null {
    if (typeof document === 'undefined') return null;
    // Split on '; ' would miss the first pair and any server that omits the
    // space; matching on the boundary is what makes a suffix collision
    // (`other_vp_browser_token`) impossible.
    const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
}

function deleteCookie(name: string): void {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=; Max-Age=0; path=/`;
}

export class SessionTokenAuthAdapter implements AuthPort {
    private state: AuthState = SIGNED_OUT;
    private listeners = new Set<(state: AuthState) => void>();
    /** Resolves once the initial `/users/me` check settles. */
    private ready: Promise<void>;

    constructor() {
        if (typeof window === 'undefined' || !readCookie(BROWSER_TOKEN_COOKIE)) {
            // No credential (or no browser) — settled immediately, signed out.
            this.ready = Promise.resolve();
            return;
        }

        this.state = HYDRATING;
        this.ready = this.resolveIdentity();
    }

    /**
     * Confirm the token and learn who it belongs to. A 401 means the session is
     * gone server-side (revoked, expired, or the record was swept), so the stale
     * cookie is cleared rather than left to fail every subsequent call.
     *
     * A *network* failure is deliberately NOT treated as signed-out: dropping
     * the user to the login screen because one request failed offline would be
     * a worse answer than keeping the session and letting the next call retry.
     */
    private async resolveIdentity(): Promise<void> {
        const token = readCookie(BROWSER_TOKEN_COOKIE);
        if (!token) {
            this.transition(SIGNED_OUT);
            return;
        }

        try {
            const profile = await api.getData<SelfProfile>('/users/me', {
                headers: { Authorization: `Bearer ${token}` },
            });
            this.transition({ status: 'signed-in', user: toPortUser(profile) });
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) {
                deleteCookie(BROWSER_TOKEN_COOKIE);
                this.transition(SIGNED_OUT);
                return;
            }
            // Transient — keep the credential, report signed-in-unknown by
            // falling back to signed-out only if we never had a user.
            this.transition(this.state.status === 'signed-in' ? this.state : SIGNED_OUT);
        }
    }

    private transition(next: AuthState) {
        this.state = next;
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

    async whenReady(timeoutMs = 10_000): Promise<Result<AuthState, AuthError>> {
        const timedOut = Symbol('timeout');
        const race = await Promise.race([
            this.ready.then(() => this.state),
            new Promise<typeof timedOut>((resolve) => setTimeout(() => resolve(timedOut), timeoutMs)),
        ]);
        if (race === timedOut) return err({ code: 'hydrating' });
        return ok(race);
    }

    /**
     * The cookie is re-read on every call rather than cached in a field: it is
     * the single source of truth, and another tab (or a fresh login in this
     * one) can replace it underneath us. `forceRefresh` is meaningless here —
     * an opaque token has no refresh, it is valid until revoked or expired —
     * so it is accepted and ignored rather than triggering a pointless round
     * trip on the API client's 401-retry path.
     */
    async getToken(): Promise<Result<string, AuthError>> {
        const token = readCookie(BROWSER_TOKEN_COOKIE);
        if (!token) return err({ code: 'not-signed-in' });
        return ok(token);
    }

    /**
     * Start the AT Protocol OAuth redirect.
     *
     * Sign-in *completes* server-side — the callback route mints the session and
     * hands back the cookie this adapter reads — but somebody still has to fire
     * the starting gun, and that is a browser call. `POST
     * /api/v1/atproto/authorize-login` is unauthenticated by design (the whole
     * point is that there is no session yet) and same-origin by necessity: the
     * DPoP handshake is held by the `@atproto/oauth-client-node` agent on this
     * origin, with a per-PDS callback URL registered against it. See
     * `SAME_ORIGIN_PATHS` in `@vox-pop/web-api/client`, which routes this path
     * to our own origin rather than the BFF.
     *
     * This branch was inherited verbatim from the deleted Firebase adapter.
     * Losing it when that adapter went away is what broke login outright: the
     * widget got `ok: false` on every attempt and showed "Could not start
     * Bluesky sign-in". It was never Firebase-dependent — it is plain HTTP —
     * so it belongs on whichever adapter apps/web's login surface is running.
     */
    async signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        if (opts.method === 'did-oauth') {
            try {
                // `postData` unwraps the standard envelope, so this is `.data`.
                const data = await api.postData<{ url?: string }>('/atproto/authorize-login', {
                    handle: opts.handle,
                });
                // Guard defensively: a malformed 200 should surface as a clean
                // error rather than throw a TypeError on the caller's redirect.
                if (!data?.url) {
                    return err({
                        code: 'internal-error',
                        cause: 'Authorization URL missing from authorize-login response',
                    });
                }
                return ok({ method: 'did-oauth', redirectUrl: data.url });
            } catch (error) {
                if (error instanceof ApiError && error.status === 429) {
                    return err({ code: 'rate-limited' });
                }
                return err({
                    code: 'internal-error',
                    cause: error instanceof Error ? error.message : String(error),
                });
            }
        }

        // Phone is NOT a sign-in method on apps/web — AT Protocol OAuth is the
        // only door in. A number is something you ADD to an existing account
        // from Settings, via `linkPhone` below.
        return err({
            code: 'internal-error',
            cause: 'Phone sign-in is not supported — apps/web signs in with AT Protocol OAuth',
        });
    }

    async confirmSignIn(_opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        return err({
            code: 'internal-error',
            cause: 'Nothing to confirm — the AT Protocol callback completes sign-in server-side',
        });
    }

    /**
     * Bearer header for the BFF calls below. The adapter is its own token
     * source, so this reuses `getToken()` rather than reaching for
     * `authenticatedApi` (which would need a token provider that is... this).
     */
    private async authHeader(): Promise<Result<Record<string, string>, AuthError>> {
        const token = await this.getToken();
        if (!token.ok) return token;
        return ok({ Authorization: `Bearer ${token.value}` });
    }

    /**
     * Step 1 of adding a number to the CURRENT account. Identical to the
     * Firebase adapter's implementation because it was already pure HTTP —
     * `POST /auth/otp/send` hands off to Twilio Verify, and nothing about
     * binding a number to an account ever needed the Firebase SDK.
     */
    async linkPhone(opts: LinkPhoneOptions): Promise<Result<{ confirmationId: string }, AuthError>> {
        if (this.state.status !== 'signed-in') return err({ code: 'not-signed-in' });
        const auth = await this.authHeader();
        if (!auth.ok) return auth;

        try {
            await api.postData('/auth/otp/send', { phoneNumber: opts.phoneNumber }, { headers: auth.value });
            return ok({ confirmationId: opts.phoneNumber });
        } catch (error) {
            return err(classifyError(error, 'phone'));
        }
    }

    /**
     * Step 2: check the code and bind the number. `/auth/otp/link`, never
     * `/auth/otp/verify` — verify signs you in AS the number, which for a
     * signed-in user adding a second credential is precisely wrong.
     */
    async confirmLinkPhone(opts: ConfirmLinkPhoneOptions): Promise<Result<void, AuthError>> {
        if (this.state.status !== 'signed-in') return err({ code: 'session-lost' });
        const auth = await this.authHeader();
        if (!auth.ok) return auth;

        const uid = this.state.user.uid;
        try {
            await api.postData(
                '/auth/otp/link',
                { phoneNumber: opts.confirmationId, code: opts.code },
                { headers: auth.value },
            );
        } catch (error) {
            return err(classifyError(error, 'code'));
        }

        // The link happened server-side, so nothing will notify us. Emit the
        // transition or `useAuthState` consumers show a stale "no phone" until
        // a reload — the same reason the Firebase adapter does this.
        this.transition({ status: 'signed-in', user: { uid, phoneNumber: opts.confirmationId } });
        return ok(undefined);
    }

    /**
     * Sign out: revoke server-side, clear the server session cookie, then drop
     * the local credential.
     *
     * Revocation goes first and is best-effort. Without it, "sign out" would
     * only forget the token locally while the server-side record stayed valid
     * for its full 30-day life — which for a credential that lived in a cookie
     * on a possibly-shared device is not sign-out at all.
     */
    async signOut(): Promise<Result<void, AuthError>> {
        const auth = await this.authHeader();

        if (auth.ok) {
            try {
                await api.postData('/auth/otp/revoke', undefined, { headers: auth.value });
            } catch {
                // Best-effort: a failed revoke must not strand the user signed
                // in on this device. The cookie still goes.
            }
        }

        try {
            // Same-origin route; clears the HttpOnly `__session` cookie that RSC
            // verifies. Without this the browser would look signed out while
            // every server render still saw a session.
            await api.delete('/auth/session');
        } catch {
            // Best-effort, as above.
        }

        deleteCookie(BROWSER_TOKEN_COOKIE);
        this.transition(SIGNED_OUT);
        return ok(undefined);
    }
}

function toPortUser(profile: SelfProfile): PortUser {
    // The BFF names the id field `id`; the port names it `uid`. Getting this
    // wrong is how apps/public once carried `uid: undefined` as an identity.
    return { uid: profile.id, phoneNumber: profile.phoneNumber ?? null };
}

/** Map a failed BFF call onto a typed `AuthError`. */
function classifyError(error: unknown, which: 'phone' | 'code'): AuthError {
    if (error instanceof ApiError) {
        if (error.status === 429) return { code: 'rate-limited' };
        if (error.status === 400) return { code: 'invalid-credential', which };
        if (error.status === 409) return { code: 'invalid-credential', which };
        return { code: 'internal-error', cause: `${error.status}: ${error.message}` };
    }
    return {
        code: 'internal-error',
        cause: error instanceof Error ? error.message : String(error),
    };
}

let instance: SessionTokenAuthAdapter | null = null;

/**
 * The shared adapter. A singleton for the same reason the Firebase one was:
 * `<AuthAdapterScope>` remounts on cross-route-group navigation, and a fresh
 * instance each time would re-hydrate (and re-fetch `/users/me`) on every such
 * nav. See `components/auth/auth-adapter-scope.tsx`.
 */
export function getSessionTokenAdapter(): AuthPort {
    if (!instance) {
        instance = new SessionTokenAuthAdapter();
    }
    return instance;
}
