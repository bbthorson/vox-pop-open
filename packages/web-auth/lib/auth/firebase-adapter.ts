/**
 * FirebaseAuthAdapter — the Firebase-backed implementation of `AuthPort`.
 *
 * Step 2 of `specs/drafts/auth-finalization-plan.md` (§ Phase A). It wraps
 * the Firebase SDK plumbing that today lives inline in
 * `components/auth/FirebaseAuthProvider.tsx` — the `onAuthStateChanged`
 * listener, the `getIdToken` call, the `signInWithPhoneNumber` flow, and
 * the lazy reCAPTCHA init — behind the canonical port contract.
 *
 * ## Design: dependency injection, not direct SDK imports
 *
 * The adapter never imports the heavy Firebase client module at runtime.
 * It takes its Firebase surface via {@link FirebaseAuthAdapterDeps}:
 *   - an {@link AuthService} (the existing injectable wrapper around the
 *     `Auth` instance — `currentUser`, `onAuthStateChanged`,
 *     `signInWithPhoneNumber`, `signOut`)
 *   - a `createRecaptchaVerifier` factory (wraps `initRecaptchaVerifier`)
 *
 * Two payoffs:
 *   1. Tests inject lightweight fakes — no `firebase/auth` mock, no jsdom
 *      IndexedDB dance for the SDK's persistence layer.
 *   2. The adapter stays SDK-chunk-neutral. Only `import type` references
 *      reach into `firebase/auth`, and those erase at compile time, so the
 *      ~200kB savings on anonymous routes (PR #397) survive the migration.
 *
 * The concrete wiring (real `FirebaseAuthService` + a factory that calls
 * `initRecaptchaVerifier(firebaseAuth)`) is assembled by the provider in
 * Step 6's hoist; for Step 2 the adapter exists and is unit-tested, and
 * the provider delegates its token retrieval through it.
 *
 * State is driven solely by the auth-state listener (mirroring today's
 * provider). `getToken` failures surface as `Result` errors without
 * mutating the state machine — recovery is the caller's concern, and the
 * `refresh-failed` *state* (vs. the `refresh-failed` *error code*) is a
 * later concern once a real refresh-failure signal exists to drive it.
 */

import type { ConfirmationResult, RecaptchaVerifier } from 'firebase/auth';
import type { AuthService } from '@vox-pop/web-auth/services/auth-service';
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
     * Lazily construct + render a reCAPTCHA verifier. The real wiring
     * passes `() => initRecaptchaVerifier(firebaseAuth)` from
     * `lib/auth/recaptcha-init.ts`. Rejects on misconfiguration (bad
     * site key, unallowlisted domain) — the adapter maps that to
     * `verification-misconfigured`.
     */
    createRecaptchaVerifier: () => Promise<RecaptchaVerifierLike>;
    /**
     * Optional probe for whether reCAPTCHA Enterprise activation succeeded
     * (`true`/`false`) or hasn't resolved / isn't applicable (`null`). Read
     * lazily at send time — not captured at construction — so it reflects the
     * async `initializeRecaptchaConfig` outcome. Logged alongside phone-OTP
     * sends so a "Send code succeeds but no SMS" report can distinguish a
     * misconfigured Enterprise key (`false`) from a delivery/quota issue
     * (`true`). Omitted in SSR / unit tests.
     */
    getRecaptchaEnterpriseReady?: () => boolean | null;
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

/** Read a Firebase `auth/*` error code off an unknown thrown value. */
function firebaseCode(error: unknown): string | undefined {
    if (error && typeof error === 'object' && 'code' in error) {
        const code = (error as { code: unknown }).code;
        if (typeof code === 'string') return code;
    }
    return undefined;
}

/**
 * Map a thrown Firebase Auth error onto the typed {@link AuthError}
 * catalog. Credential rejections are flagged by `which` ('phone' for the
 * `signIn` step, 'code' for the OTP `confirmSignIn` step) so the Step 5
 * message catalog can pick the right copy. Anything unrecognized — and
 * anything without a Firebase `auth/*` code at all (network failures,
 * programming errors) — lands as `internal-error` carrying the original
 * message for logs, rather than masquerading as a bad credential.
 */
function classifySignInError(error: unknown): AuthError {
    const code = firebaseCode(error);
    switch (code) {
        case 'auth/invalid-phone-number':
        case 'auth/missing-phone-number':
            return { code: 'invalid-credential', which: 'phone' };
        case 'auth/invalid-verification-code':
        case 'auth/missing-verification-code':
        case 'auth/code-expired':
            return { code: 'invalid-credential', which: 'code' };
        case 'auth/credential-already-in-use':
        case 'auth/provider-already-linked':
            return { code: 'credential-in-use' };
        case 'auth/too-many-requests':
            return { code: 'rate-limited' };
        case 'auth/captcha-check-failed':
        case 'auth/invalid-app-credential':
        case 'auth/missing-app-credential':
            return { code: 'verification-misconfigured', cause: messageOf(error) };
        default:
            return { code: 'internal-error', cause: messageOf(error) };
    }
}

export class FirebaseAuthAdapter implements AuthPort {
    private state: AuthState = { status: 'hydrating' };
    private readonly subscribers = new Set<(state: AuthState) => void>();

    /** Resolvers parked by `whenReady` while the adapter is still hydrating. */
    private readonly readyWaiters = new Set<(state: AuthState) => void>();

    /** Cached verifier — `getRecaptchaVerifier` is idempotent. */
    private recaptchaVerifier: RecaptchaVerifierLike | null = null;
    /** De-dupes concurrent `getRecaptchaVerifier` calls before the cache fills. */
    private recaptchaInflight: Promise<Result<RecaptchaVerifierLike, AuthError>> | null = null;

    /** Pending phone confirmations keyed by `confirmationId` (Firebase `verificationId`). */
    private readonly pendingConfirmations = new Map<string, ConfirmationResult>();

    /** Pending link-phone confirmations — separate from sign-in confirmations because
     *  their `.confirm()` links (not signs in), and we need to keep them alive through
     *  the two-step linkPhone → confirmLinkPhone flow. The uid of the initiating user
     *  is stored alongside so confirmLinkPhone can reject a session switch mid-flow. */
    private readonly pendingLinkConfirmations = new Map<string, { confirmation: ConfirmationResult; uid: string }>();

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

    // -- reCAPTCHA -------------------------------------------------------------

    getRecaptchaVerifier(): Promise<Result<RecaptchaVerifierLike, AuthError>> {
        if (this.recaptchaVerifier) {
            return Promise.resolve(ok(this.recaptchaVerifier));
        }
        if (this.recaptchaInflight) {
            return this.recaptchaInflight;
        }
        this.recaptchaInflight = (async () => {
            try {
                const verifier = await this.deps.createRecaptchaVerifier();
                // Wrap via Proxy rather than a bare `{ verify, clear }` object.
                // The returned verifier is handed to `signInWithPhoneNumber`,
                // which requires a full Firebase `ApplicationVerifier` — most
                // importantly `type === 'recaptcha'`. A hand-built object drops
                // `type` (and any other field the SDK reads) and fails with
                // `auth/argument-error`. The Proxy forwards every property of
                // the real verifier (and even passes `instanceof
                // RecaptchaVerifier`), intercepting ONLY `clear()` to invalidate
                // this adapter's cache so the next call re-renders a fresh
                // verifier (the port's "freshly-rendered after clear" promise).
                // The identity guard stops a stale wrapper's late `clear()` from
                // evicting a newer cached verifier.
                // Arrow `get` trap keeps `this` lexically bound to the adapter
                // (the engine's would-be `this` = the handler is ignored), so
                // no `this`-aliasing is needed.
                const wrapped: RecaptchaVerifierLike = new Proxy(verifier, {
                    get: (target, prop) => {
                        if (prop === 'clear') {
                            return () => {
                                target.clear();
                                if (this.recaptchaVerifier === wrapped) {
                                    this.recaptchaVerifier = null;
                                }
                            };
                        }
                        const value = Reflect.get(target, prop);
                        return typeof value === 'function' ? value.bind(target) : value;
                    },
                });
                this.recaptchaVerifier = wrapped;
                return ok(wrapped);
            } catch (error) {
                return err({ code: 'verification-misconfigured', cause: messageOf(error) });
            } finally {
                this.recaptchaInflight = null;
            }
        })();
        return this.recaptchaInflight;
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

        try {
            // The port's `RecaptchaVerifierLike` is a structural subset of
            // Firebase's `RecaptchaVerifier` (both expose `verify`/`clear`),
            // so the real verifier passes through unchanged; the cast just
            // satisfies the SDK signature.
            const confirmation = await this.deps.authService.signInWithPhoneNumber(
                opts.phoneNumber,
                opts.verifier as unknown as RecaptchaVerifier,
            );
            this.pendingConfirmations.set(confirmation.verificationId, confirmation);
            // Firebase ACCEPTED the request and returned a verificationId — the
            // SMS is now Firebase's responsibility. If a user reports the code
            // screen appearing but no SMS arriving, this success log (paired
            // with the Enterprise-readiness probe) is the discriminator: the
            // resolve happened, so the cause is delivery/config (test numbers,
            // SMS region policy, quota, or a misconfigured Enterprise key) and
            // not the app's send path. See the OTP delivery checklist.
            console.info('[auth] phone-OTP send resolved', {
                hasConfirmationId: Boolean(confirmation.verificationId),
                recaptchaEnterpriseReady: this.deps.getRecaptchaEnterpriseReady?.() ?? null,
            });
            return ok({ method: 'firebase-phone', confirmationId: confirmation.verificationId });
        } catch (error) {
            const authError = classifySignInError(error);
            console.warn('[auth] phone-OTP send failed', {
                code: authError.code,
                firebaseCode: firebaseCode(error),
                recaptchaEnterpriseReady: this.deps.getRecaptchaEnterpriseReady?.() ?? null,
            });
            return err(authError);
        }
    }

    async confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        const confirmation = this.pendingConfirmations.get(opts.confirmationId);
        if (!confirmation) {
            // No live confirmation for this handle — the OTP can't be checked.
            return err({ code: 'invalid-credential', which: 'token' });
        }
        try {
            await confirmation.confirm(opts.code);
            this.pendingConfirmations.delete(opts.confirmationId);
            // State flips to `signed-in` via the auth-state listener.
            return ok(undefined);
        } catch (error) {
            return err(classifySignInError(error));
        }
    }

    // -- Credential linking (state-preserving) ---------------------------------

    async linkPhone(opts: LinkPhoneOptions): Promise<Result<{ confirmationId: string }, AuthError>> {
        const user = this.deps.authService.currentUser;
        if (!user) {
            return err({ code: 'not-signed-in' });
        }
        try {
            // `linkWithPhoneNumber` (not `signInWithPhoneNumber`) sends the OTP
            // and returns a ConfirmationResult whose `.confirm()` LINKS the
            // phone credential to the current user instead of signing in as the
            // phone user. This preserves the reCAPTCHA Enterprise token context
            // through to the confirm step — using `signInWithPhoneNumber` here
            // and then calling `linkWithCredential` with raw parts caused a 400
            // in ENFORCE mode because the Enterprise token was lost between the
            // two calls.
            const confirmation = await this.deps.authService.linkWithPhoneNumber(
                user,
                opts.phoneNumber,
                opts.verifier as unknown as RecaptchaVerifier,
            );
            this.pendingLinkConfirmations.set(confirmation.verificationId, { confirmation, uid: user.uid });
            return ok({ confirmationId: confirmation.verificationId });
        } catch (error) {
            return err(classifySignInError(error));
        }
    }

    async confirmLinkPhone(opts: ConfirmLinkPhoneOptions): Promise<Result<void, AuthError>> {
        const pending = this.pendingLinkConfirmations.get(opts.confirmationId);
        if (!pending) {
            return err({ code: 'invalid-credential', which: 'token' });
        }
        const currentUser = this.deps.authService.currentUser;
        if (!currentUser || currentUser.uid !== pending.uid) {
            return err({ code: 'session-lost' });
        }
        try {
            const userCredential = await pending.confirmation.confirm(opts.code);
            this.pendingLinkConfirmations.delete(opts.confirmationId);
            // Firebase does NOT fire onAuthStateChanged on a credential link
            // (same user, just updated providerData/phoneNumber) — so the
            // listener won't refresh our state machine. Emit the transition
            // ourselves with the post-link profile, or subscribers
            // (useAuthState) keep seeing the stale `phoneNumber: null` until
            // a reload.
            this.transition({
                status: 'signed-in',
                user: { uid: userCredential.user.uid, phoneNumber: userCredential.user.phoneNumber ?? null },
            });
            return ok(undefined);
        } catch (error) {
            return err(classifySignInError(error));
        }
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
