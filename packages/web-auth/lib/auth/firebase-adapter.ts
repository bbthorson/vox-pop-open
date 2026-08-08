/**
 * FirebaseAuthAdapter — the Firebase-backed implementation of `AuthPort`.
 *
 * Step 2 of `specs/drafts/auth-finalization-plan.md` (§ Phase A). It wraps
 * the Firebase SDK plumbing that used to live inline in
 * `components/auth/FirebaseAuthProvider.tsx` — the `onAuthStateChanged`
 * listener and the `getIdToken` call — behind the canonical port contract.
 *
 * ## Firebase is the SESSION, not the sign-in
 *
 * **AT Protocol OAuth is the only sign-in method on apps/web.** Firebase phone
 * auth (`signInWithPhoneNumber`, `linkWithPhoneNumber`, and the reCAPTCHA
 * challenge each requires) is gone from this adapter. What Firebase still
 * provides is the session: the OAuth callback mints a custom token, the client
 * exchanges it, and the resulting ID token is what the BFF authenticates.
 *
 * `linkPhone`/`confirmLinkPhone` survive, because a phone number is still what
 * missed-call forwarding keys on — but they are now HTTP calls to the BFF's
 * Twilio Verify endpoints, not Firebase credential linking. Nothing about
 * adding a number to an account requires the phone-auth SDK.
 *
 * ## Design: dependency injection, not direct SDK imports
 *
 * The adapter never imports the heavy Firebase client module at runtime.
 * It takes its Firebase surface via {@link FirebaseAuthAdapterDeps}:
 *   - an {@link AuthService} (the existing injectable wrapper around the
 *     `Auth` instance — `currentUser`, `onAuthStateChanged`, `signOut`)
 *
 * Two payoffs:
 *   1. Tests inject lightweight fakes — no `firebase/auth` mock, no jsdom
 *      IndexedDB dance for the SDK's persistence layer.
 *   2. The adapter stays SDK-chunk-neutral. Only `import type` references
 *      reach into `firebase/auth`, and those erase at compile time, so the
 *      ~200kB savings on anonymous routes (PR #397) survive the migration.
 *
 * The concrete wiring (a real `FirebaseAuthService`) is assembled by the
 * provider in Step 6's hoist; the adapter is unit-tested against fakes, and
 * the provider delegates its token retrieval through it.
 *
 * State is driven solely by the auth-state listener (mirroring today's
 * provider). `getToken` failures surface as `Result` errors without
 * mutating the state machine — recovery is the caller's concern, and the
 * `refresh-failed` *state* (vs. the `refresh-failed` *error code*) is a
 * later concern once a real refresh-failure signal exists to drive it.
 */

import type { AuthService } from '@vox-pop/web-auth/services/auth-service';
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
} from '@vox-pop/web-auth/ports/auth-port';

/**
 * Server-session-cookie sync. The Firebase ID token is the client
 * credential; the httpOnly `__session` cookie is the server's
 * RSC-readable mirror of it. `refresh()` re-mints the cookie from the
 * current token; `clear()` deletes it. Both are best-effort (the caller
 * swallows failures — a stale/missing cookie just means the next RSC
 * request re-authenticates via the Bearer path).
 *
 * Injected (not imported) so the adapter stays HTTP-client-agnostic and
 * unit-testable; the real wiring in `firebase-adapter-instance.ts` backs
 * it with `POST` / `DELETE /auth/session`. Omitted on the SSR/stub path.
 */
export interface SessionSync {
    /** Re-mint the `__session` cookie from the current ID token. */
    refresh(): Promise<void>;
    /** Delete the `__session` cookie. */
    clear(): Promise<void>;
}

/**
 * The minimal Firebase surface the adapter needs, injected rather than
 * imported. See the file header for why.
 */
export interface FirebaseAuthAdapterDeps {
    /** Wraps the live `Auth` instance — sign-in/out, state listener, current user. */
    authService: AuthService;
    /**
     * Optional server-session-cookie lifecycle. When provided, the adapter
     * keeps the `__session` cookie alive on every ID-token rotation and
     * clears it on `signOut`. This is the behaviour that used to live in
     * `FirebaseAuthProvider` (`onIdTokenChanged` → `POST /auth/session`,
     * `logout` → `DELETE /auth/session`); it moved here when that provider
     * was retired, so every `signOut` caller gets correct teardown. Omitted
     * in SSR / unit tests.
     */
    sessionSync?: SessionSync;
}

/** Best-effort message extraction for the `cause` fields on `AuthError`. */
function messageOf(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    return String(error);
}

/**
 * Map a failed BFF phone-link call onto the typed {@link AuthError} catalog.
 *
 * Linking is an HTTP call now, so failures classify by status rather than by
 * Firebase `auth/*` code — the classifier that did the latter was deleted along
 * with the phone-auth paths that were its only callers. `ApiError.status` is the
 * only signal the client keeps (the envelope's `error.code` is discarded in
 * transit), which is enough for the outcomes a user can act on differently:
 *
 *   - **409** — the number is on someone else's account. This is the one that
 *     most needs its own copy: it is not a typo, and retrying cannot fix it.
 *   - **429** — rate limited, by IP or by that number's hourly SMS budget.
 *   - **400** — the code or the number itself was rejected.
 */
function classifyLinkError(error: unknown, which: 'phone' | 'code'): AuthError {
    if (error instanceof ApiError) {
        if (error.status === 409) return { code: 'credential-in-use' };
        if (error.status === 429) return { code: 'rate-limited' };
        if (error.status === 400) return { code: 'invalid-credential', which };
        if (error.status === 401) return { code: 'session-lost' };
        return { code: 'internal-error', cause: `${error.status}: ${error.message}` };
    }
    return { code: 'internal-error', cause: messageOf(error) };
}

export class FirebaseAuthAdapter implements AuthPort {
    private state: AuthState = { status: 'hydrating' };
    private readonly subscribers = new Set<(state: AuthState) => void>();

    /** Resolvers parked by `whenReady` while the adapter is still hydrating. */
    private readonly readyWaiters = new Set<(state: AuthState) => void>();

    constructor(private readonly deps: FirebaseAuthAdapterDeps) {
        // Single source of truth for state — collapses the racing
        // `loading`/`user`/`currentUser` signals the provider juggled.
        this.deps.authService.onAuthStateChanged((user) => {
            this.transition(
                user
                    ? {
                          status: 'signed-in',
                          user: { uid: user.uid, phoneNumber: user.phoneNumber ?? null },
                      }
                    : { status: 'signed-out' },
            );
        });

        // Keep the server `__session` cookie alive: re-mint it whenever
        // Firebase rotates the ID token (sign-in + ~hourly refresh). Mirrors
        // the retired provider's `onIdTokenChanged` → `POST /auth/session`.
        // Best-effort + fire-and-forget — a failed sync must not wedge auth.
        if (this.deps.sessionSync) {
            const sessionSync = this.deps.sessionSync;
            this.deps.authService.onIdTokenChanged((user) => {
                if (user) {
                    void sessionSync.refresh().catch((error) => {
                        console.warn('[FirebaseAuthAdapter] session refresh failed:', error);
                    });
                }
            });
        }
    }

    private transition(next: AuthState): void {
        this.state = next;
        for (const cb of this.subscribers) cb(next);
        // `whenReady` only captures the *initial* settle — once we leave
        // `hydrating`, flush and drop every parked waiter.
        if (next.status !== 'hydrating' && this.readyWaiters.size > 0) {
            for (const resolve of this.readyWaiters) resolve(next);
            this.readyWaiters.clear();
        }
    }

    // -- Reactive state --------------------------------------------------------

    subscribe(callback: (state: AuthState) => void): () => void {
        this.subscribers.add(callback);
        callback(this.state); // fire immediately with current state
        return () => {
            this.subscribers.delete(callback);
        };
    }

    getState(): AuthState {
        return this.state;
    }

    whenReady(timeoutMs = 10000): Promise<Result<AuthState, AuthError>> {
        if (this.state.status !== 'hydrating') {
            return Promise.resolve(ok(this.state));
        }
        return new Promise((resolve) => {
            let settled = false;
            const waiter = (state: AuthState) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(ok(state));
            };
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                this.readyWaiters.delete(waiter);
                // Still hydrating after the deadline — let the caller show a
                // "still loading…" affordance rather than hang forever.
                resolve(err({ code: 'hydrating' }));
            }, timeoutMs);
            this.readyWaiters.add(waiter);
        });
    }

    // -- Token retrieval -------------------------------------------------------

    async getToken(opts?: { forceRefresh?: boolean }): Promise<Result<string, AuthError>> {
        if (this.state.status === 'hydrating') {
            return err({ code: 'hydrating' });
        }
        const user = this.deps.authService.currentUser;
        if (!user) {
            return err({ code: 'not-signed-in' });
        }
        try {
            const token = await user.getIdToken(opts?.forceRefresh ?? false);
            return ok(token);
        } catch (error) {
            // If the user vanished mid-call (cross-tab sign-out), that's a
            // distinct, recoverable race — surface it as `session-lost` so
            // the caller can re-prompt rather than treat it as a refresh bug.
            if (!this.deps.authService.currentUser) {
                return err({ code: 'session-lost' });
            }
            return err({ code: 'refresh-failed', cause: messageOf(error) });
        }
    }

    // -- Sign-in lifecycle -----------------------------------------------------

    async signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        // AT Protocol OAuth redirect — call the unauthenticated authorize-login
        // route, get back a PDS redirect URL, and return it to the caller.
        // The user navigates there; on return the callback route completes sign-in.
        if (opts.method === 'did-oauth') {
            try {
                const res = await fetch('/api/v1/atproto/authorize-login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ handle: opts.handle }),
                });
                if (!res.ok) {
                    // Standard error envelope: `{ success: false, error: { message } }`.
                    const body = await res.json().catch(() => ({})) as { error?: { message?: string } };
                    return err({ code: 'internal-error', cause: body.error?.message ?? `authorize-login ${res.status}` });
                }
                // Standard success envelope: `{ success: true, data: { url } }`.
                // Guard defensively — a malformed 200 returns a clean error
                // rather than throwing a TypeError on `body.data.url`.
                const body = await res.json().catch(() => ({})) as { data?: { url?: string } };
                if (!body?.data?.url) {
                    return err({ code: 'internal-error', cause: 'Authorization URL missing from authorize-login response' });
                }
                return ok({ method: 'did-oauth', redirectUrl: body.data.url });
            } catch (error) {
                return err({ code: 'internal-error', cause: messageOf(error) });
            }
        }

        // Phone is NOT a sign-in method on apps/web.
        //
        // AT Protocol OAuth is the only door in. The phone-auth branch that
        // used to live here (`signInWithPhoneNumber` + reCAPTCHA) is gone with
        // the rest of Firebase phone auth; a number is something you ADD to an
        // account from Settings, via `linkPhone` below.
        return err({
            code: 'internal-error',
            cause: 'Phone sign-in is not supported — apps/web signs in with AT Protocol OAuth',
        });
    }

    async confirmSignIn(_opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        // Nothing to confirm: `signIn` never hands out a phone confirmation
        // handle on this adapter, and the `did-oauth` flow completes through
        // the callback route rather than a second client call.
        return err({
            code: 'internal-error',
            cause: 'Phone sign-in is not supported — apps/web signs in with AT Protocol OAuth',
        });
    }

    // -- Credential linking (state-preserving) ---------------------------------

    /**
     * Step 1 of adding a number to the CURRENT account: ask the BFF to text a
     * code. No Firebase involvement — `POST /auth/otp/send` hands off to Twilio
     * Verify, the same endpoint the public reply gate uses.
     *
     * The returned `confirmationId` is just the E.164 number. Firebase's
     * `linkWithPhoneNumber` returned an opaque `verificationId` that had to be
     * held in a client-side map (and kept alive across the two steps); Twilio
     * Verify keys its check on the number itself, so there is no session to
     * carry and no map to leak.
     */
    async linkPhone(opts: LinkPhoneOptions): Promise<Result<{ confirmationId: string }, AuthError>> {
        const user = this.deps.authService.currentUser;
        if (!user) {
            return err({ code: 'not-signed-in' });
        }
        const auth = await this.authHeader();
        if (!auth.ok) return auth;

        try {
            await api.postData('/auth/otp/send', { phoneNumber: opts.phoneNumber }, { headers: auth.value });
            return ok({ confirmationId: opts.phoneNumber });
        } catch (error) {
            return err(classifyLinkError(error, 'phone'));
        }
    }

    /**
     * Step 2: check the code and bind the number to the caller's account.
     *
     * `POST /auth/otp/link` is deliberately not `/auth/otp/verify` — verify
     * signs you in AS the number, which for a signed-in user adding a second
     * credential is precisely the wrong outcome.
     */
    async confirmLinkPhone(opts: ConfirmLinkPhoneOptions): Promise<Result<void, AuthError>> {
        const currentUser = this.deps.authService.currentUser;
        if (!currentUser) {
            return err({ code: 'session-lost' });
        }
        const auth = await this.authHeader();
        if (!auth.ok) return auth;

        try {
            await api.postData(
                '/auth/otp/link',
                { phoneNumber: opts.confirmationId, code: opts.code },
                { headers: auth.value },
            );
        } catch (error) {
            return err(classifyLinkError(error, 'code'));
        }

        // The link happened server-side, so the client's Firebase `User` still
        // reports the old `phoneNumber` and no listener will fire (this was
        // true of Firebase credential linking too — same user, updated
        // profile). Emit the transition ourselves or `useAuthState` consumers
        // show a stale "no phone" until a reload.
        this.transition({
            status: 'signed-in',
            user: { uid: currentUser.uid, phoneNumber: opts.confirmationId },
        });
        return ok(undefined);
    }

    /**
     * Bearer header for the BFF calls above. The adapter is its own token
     * source, so this reuses `getToken()` rather than reaching for
     * `authenticatedApi` (which would need a token provider that is... this).
     */
    private async authHeader(): Promise<Result<Record<string, string>, AuthError>> {
        const token = await this.getToken();
        if (!token.ok) return token;
        return ok({ Authorization: `Bearer ${token.value}` });
    }

    async signOut(): Promise<Result<void, AuthError>> {
        try {
            // Delete the server `__session` cookie first (best-effort — a
            // failed clear must not block client sign-out). Mirrors the
            // retired provider's `logout` (`DELETE /auth/session` → signOut).
            if (this.deps.sessionSync) {
                try {
                    await this.deps.sessionSync.clear();
                } catch (error) {
                    console.warn('[FirebaseAuthAdapter] session clear failed:', error);
                }
            }
            await this.deps.authService.signOut();
            // State flips to `signed-out` via the auth-state listener.
            return ok(undefined);
        } catch (error) {
            return err({ code: 'internal-error', cause: messageOf(error) });
        }
    }
}
