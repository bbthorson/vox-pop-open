/**
 * SessionTokenAuthAdapter — the `AuthPort` apps/web creators run on, backed by
 * the **creator-audience session JWT** the server issues at login.
 *
 * This is what takes the Firebase client SDK out of apps/web's browser bundle
 * (identity phase 1). It imports no Firebase surface at all: the credential is
 * minted server-side by the AT Protocol callback (`lib/auth/server-login.ts`),
 * handed over in the readable `__session` cookie, and presented back to the BFF
 * as `Authorization: Bearer`.
 *
 * ## What changed in collapse phases 3 and 4
 *
 * This adapter used to read its own cookie, `vp_browser_token`, holding the
 * opaque `vps_` bearer — resolved by the BFF through a Firestore lookup on every
 * call and alive for **30 days**. Phase 3 put the 15-minute session JWT in that
 * cookie; phase 4 deleted the cookie and dropped `HttpOnly` from `__session`, so
 * this now reads the exact cookie RSC verifies.
 *
 * That is the divergence `specs/auth-credential-collapse.md` § 1 is about,
 * closed twice over: phase 3 made the two values equal, phase 4 made them the
 * same value. Equal values can drift — one cookie can be cleared, or expire, or
 * be rewritten without the other; the same value cannot.
 *
 * The cost is renewal, and it is the whole of the added complexity below.
 * `vps_` outlived any tab, so this adapter never needed one; fifteen minutes
 * does not. Middleware renews on document navigation, which covers a user who
 * clicks around and misses entirely the user who opens the dashboard and reads.
 * So `getToken` renews **proactively**, through
 * `POST /api/v1/auth/session/refresh` — see `renew()` on why that is
 * single-flighted rather than fired per call.
 *
 * ## Why a cookie rather than localStorage
 *
 * apps/public's `HttpOtpAuthAdapter` persists its token in `localStorage`
 * because it receives it in a JSON response it can read. Here the credential is
 * produced during a **server-side redirect**, where there is no JS to run — a
 * cookie is the only thing the server can hand the browser directly. Keeping it
 * in the cookie (rather than copying to `localStorage` on boot) also means one
 * owner of the value and one expiry, so signing out in one tab is not silently
 * undone by a stale copy in another. It matters more now than it did: the
 * server rewrites this cookie on every renewal, and a `localStorage` copy would
 * go stale the moment middleware refreshed during a navigation.
 *
 * The cookie is deliberately NOT HttpOnly: this adapter has to read it to build
 * the Authorization header. What stays HttpOnly is `vp_refresh`, which is the
 * line that matters — script can read a 15-minute token, never the 5-day one
 * that mints more. See `SESSION_COOKIE_NAME` on why that is a hardening over
 * the 30-day readable cookie it replaces, not a concession.
 *
 * ## Identity resolution
 *
 * Still `GET /users/me` on construction, even though a JWT — unlike the opaque
 * token — has a decodable `sub`. Trusting a locally-decoded claim would mean
 * deriving identity from an *unverified* payload, and the endpoint is doing a
 * second job anyway: answering whether the session is actually live. A
 * signature this adapter cannot check is not a session check.
 */

import { api, ApiError } from '@vox-pop/bff-client/client';
import { SESSION_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import { secondsUntilExpiry } from '@vox-pop/bff-client/session-policy';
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
 * The cookie this adapter reads.
 *
 * Imported rather than duplicated. The name it replaced was declared twice —
 * here and in `apps/web/src/lib/auth/server-login.ts` — because this package
 * must not depend on the app that consumes it, and the copy carried a comment
 * saying the two must match. `@vox-pop/bff-client` is a dependency of both, so
 * there is now one declaration and nothing to keep in sync.
 */
export const SESSION_COOKIE = SESSION_COOKIE_NAME;

/**
 * Renew when the token has less than this long to live.
 *
 * Well above a round trip, because the point is to renew *before* a call needs
 * the token rather than after one has failed. It is deliberately smaller than
 * the middleware threshold (`SESSION_REFRESH_THRESHOLD_SECONDS`, 5 minutes): a
 * navigating user should be renewed by middleware on the way through, and this
 * path should engage only for the tab that is genuinely not navigating. Both
 * renewing is harmless — the grace window in the BFF's rotation covers it — but
 * spending two refresh tokens where one would do is still waste.
 */
const RENEW_THRESHOLD_SECONDS = 60;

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
    // (`other___session`) impossible.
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
        if (typeof window === 'undefined' || !readCookie(SESSION_COOKIE)) {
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
        // Via `getToken`, not the raw cookie, so a session that expired while
        // the tab was in the background (or restored from bfcache, where no
        // navigation runs middleware) renews on boot instead of resolving to a
        // 401 and a spurious sign-out.
        const token = await this.getToken();
        if (!token.ok) {
            this.transition(SIGNED_OUT);
            return;
        }

        try {
            const profile = await api.getData<SelfProfile>('/users/me', {
                headers: { Authorization: `Bearer ${token.value}` },
            });
            this.transition({ status: 'signed-in', user: toPortUser(profile) });
        } catch (error) {
            if (error instanceof ApiError && error.status === 401) {
                deleteCookie(SESSION_COOKIE);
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
     * Renew the session, at most once at a time.
     *
     * ## Why single-flight is mandatory here, not an optimisation
     *
     * The dashboard fires several `authenticatedApi` calls at once — a page
     * mounts, three hooks fetch in parallel — and each independently asks for a
     * token. If they all found an expired one and all posted to the refresh
     * route, the BFF would receive concurrent redemptions of the same refresh
     * token. Rotation with reuse detection reads a replayed token as theft and
     * **revokes the whole family**, so the naive version does not merely waste
     * calls: it signs the user out precisely when the app is busiest. Sharing
     * one in-flight promise means the BFF sees one redemption per browser.
     *
     * The BFF's 30-second grace window (`refresh-tokens.ts`) is the backstop for
     * what still races — a second tab, or a call that read the promise slot a
     * microtask before it was set. Belt and braces, in that order: the promise
     * is the mechanism, the grace window is the reason a miss is survivable
     * rather than fatal.
     *
     * The slot is cleared in a `finally` so a failed renewal does not wedge
     * every subsequent call against a permanently-rejected promise.
     */
    private renewal: Promise<boolean> | null = null;

    private renew(): Promise<boolean> {
        if (this.renewal) return this.renewal;

        this.renewal = (async () => {
            try {
                // Same-origin (see `SAME_ORIGIN_PATHS`): the refresh token is
                // HttpOnly, so only this app's own server can spend it. The
                // response body carries an expiry and nothing else — the new
                // credentials come back as `Set-Cookie`.
                await api.postData('/auth/session/refresh', undefined);
                return true;
            } catch (error) {
                if (error instanceof ApiError && error.status === 401) {
                    // The refresh family is dead (expired, unknown, or burned
                    // for reuse). The route has already cleared the cookies;
                    // reflect that locally rather than leaving the UI showing a
                    // session that can no longer authenticate anything.
                    this.transition(SIGNED_OUT);
                    return false;
                }
                // Transient — offline, a 500, a timeout. Deliberately NOT a
                // sign-out: the session may be perfectly alive and the next
                // call can retry. The caller still gets the token it has.
                return false;
            } finally {
                this.renewal = null;
            }
        })();

        return this.renewal;
    }

    /**
     * The cookie is re-read on every call rather than cached in a field: it is
     * the single source of truth, and another tab, a middleware refresh during
     * a navigation, or a fresh login can replace it underneath us. That is more
     * than a nicety now that the value rotates every 15 minutes — a cached copy
     * would go stale on the first navigation.
     *
     * `forceRefresh` is still accepted and ignored. It exists on the port for
     * Firebase's benefit; here the expiry check below already renews whenever
     * renewal would help, so honouring it would only spend refresh tokens on
     * the API client's 401-retry path for a token that is provably fine.
     */
    async getToken(): Promise<Result<string, AuthError>> {
        const token = readCookie(SESSION_COOKIE);
        if (!token) return err({ code: 'not-signed-in' });

        const remaining = secondsUntilExpiry(token);

        // `null` means the cookie is not a decodable JWT. Renewing is the right
        // move rather than presenting it: it would fail verification anyway.
        // Nothing writes a non-JWT into this cookie now, but the branch is not
        // dead code — a truncated or partially-written cookie lands here too,
        // and renewing is a better answer than a 401 the user cannot act on.
        if (remaining !== null && remaining > RENEW_THRESHOLD_SECONDS) return ok(token);

        const renewed = await this.renew();
        if (!renewed) {
            // Renewal failed. If it was fatal, `renew()` has already signed us
            // out and the cookie is gone; if it was transient, the old token is
            // still the best thing available and the call may yet succeed.
            const current = readCookie(SESSION_COOKIE);
            return current ? ok(current) : err({ code: 'not-signed-in' });
        }

        const fresh = readCookie(SESSION_COOKIE);
        return fresh ? ok(fresh) : err({ code: 'session-lost' });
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
     * `SAME_ORIGIN_PATHS` in `@vox-pop/bff-client/client`, which routes this path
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
                // A handle that doesn't resolve to a DID is the most common way
                // this call fails, and it is entirely the user's to fix. Give it
                // a typed code so the message catalog can say so — as
                // `internal-error` it rendered as "Could not start Bluesky
                // sign-in. Please try again.", which invites the one action
                // guaranteed not to work.
                //
                // Branch on `code`, not status or prose: 400 is also what a
                // malformed body returns, and matching the message would make a
                // copy edit silently change control flow (see ApiError.code).
                if (error instanceof ApiError && error.code === 'handle-not-found') {
                    return err({
                        code: 'invalid-credential',
                        which: 'handle',
                        detail: error.message,
                    });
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
     * Sign out: end the session server-side, then drop the local credential.
     *
     * One call does the revoking. `DELETE /auth/session` revokes the whole
     * refresh-token *family* and clears the cookies, which is what actually ends
     * a creator session — kill the family and the 15-minute access token is the
     * longest anything can survive.
     *
     * The `POST /auth/otp/revoke` that used to run first is gone, and so is the
     * route. It destroyed the server-side `vps_` record, which mattered
     * enormously while that 30-day token was the browser's credential; phase 3
     * moved the browser off it and phase 4 deleted the credential, at which
     * point the call was a round trip that provably did nothing.
     */
    async signOut(): Promise<Result<void, AuthError>> {
        try {
            // Same-origin route: it revokes the refresh family server-side and
            // clears the cookies. The local `deleteCookie` below is not enough
            // on its own — it cannot touch the HttpOnly refresh token, which is
            // the thing that could mint a new session.
            await api.delete('/auth/session');
        } catch {
            // Best-effort: a failed revoke must not strand the user signed in
            // on this device. The cookie still goes.
        }

        deleteCookie(SESSION_COOKIE);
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
