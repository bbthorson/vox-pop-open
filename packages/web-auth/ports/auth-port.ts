import { z } from 'zod';

/**
 * AuthPort — the canonical contract for client-side authentication.
 *
 * **Relocated from `@antiphony/core/ports/auth-port` in Stream 4 E2**, when
 * `packages/core` was deleted with core-api. It never belonged there: this is a
 * *browser* auth contract (Firebase adapters, OTP flows, React hooks) and the
 * core package was the server-side domain layer. Its consumers were always
 * `web-auth`, `apps/web` and `apps/public` — so it now lives with them, and
 * nothing about it was Antiphony's to begin with.
 *
 * Adapters (`FirebaseAuthAdapter`, `StubAuthAdapter`, a future `DidAuthAdapter`)
 * implement this shape; see `specs/drafts/auth-hardening.md`.
 *
 * ## Why this file exists
 *
 * Bugs 1/2/3 from `specs/drafts/post-roadmap-followups.md` all traced
 * back to the same auth design seams:
 *   - Silent `null` from `getToken()` overloaded across 4 distinct
 *     meanings (not signed in / hydrating / refresh failed / lost mid-call)
 *   - Aggressive `forceRefresh: true` on every protected call
 *   - Three racing "is auth ready?" signals (`loading`, `user`,
 *     `authService.currentUser`)
 *   - Per-route-group `AuthenticatedProviders` mounts → cross-layout
 *     remount races
 *   - Five fragmented user-facing error strings for 3 underlying causes
 *
 * The port collapses the auth state into one Zod-validated discriminated
 * union, and makes token retrieval return `Result<T, AuthError>` (TypeScript
 * exhaustiveness enforces both-branches handling at every call site).
 *
 * It used to carry a `getRecaptchaVerifier()` too, on the reasoning that
 * reCAPTCHA is auth infrastructure rather than a public-page UX concern. That
 * was right while Firebase phone auth existed, since Firebase requires the
 * challenge. Phone verification now runs through the BFF's Twilio Verify
 * endpoints on every surface, so nothing renders a reCAPTCHA and the method
 * was removed rather than left as a hook every adapter had to refuse.
 *
 * ## Concrete bindings
 *
 * Implementations live in `lib/auth/`:
 *   - `session-token-adapter.ts` — apps/web creators, on the creator-audience
 *     session JWT the BFF issues at login. Replaced `firebase-adapter.ts`,
 *     which is gone.
 *   - `http-otp-adapter.ts` — apps/public responders, phone OTP over the BFF,
 *     on the same JWT at the responder tier.
 *   - `stub-adapter.ts` — anonymous routes; signed-out, no network.
 *
 * Each implements `AuthPort`. Layouts inject the right adapter via a
 * thin `<AuthAdapterScope>` wrapper into a single root-mounted provider
 * — the shape that removed the per-layout remount race in PR #397.
 *
 * ## Embed portability
 *
 * `packages/brand-ui/src/ports.ts` defines its own narrower `AuthProvider`
 * interface used by `ReplyDot`. That interface is a STRICT SUBSET of the
 * canonical `AuthPort` defined here — only the fields ReplyDot actually
 * touches. When apps/web migrates to this port, the brand-ui port stays
 * compatible (apps/web's adapter satisfies both shapes). The standalone
 * `apps/embed/` Vite app continues to pass `null` for auth on the embed
 * port — it never auths in-frame.
 */

// =============================================================================
// Result<T, E> — discriminated union for type-safe error handling
// =============================================================================

/**
 * Two-variant discriminated union. Forces exhaustive handling at the
 * call site via TypeScript's narrowing on the `ok` field.
 *
 * Why not throws? Throws are invisible to the type system — a caller
 * can forget `try`/`catch` and the compiler is silent about it. With
 * `Result`, the caller MUST branch on `result.ok` to reach the value
 * or error. The class of "I forgot to handle the failure" bugs that
 * surfaced in Bug 2 (where `submitReply` awaited `getToken(true)` and
 * the thrown refresh failure escaped the function unannounced) is
 * structurally impossible against this contract.
 */
export type Result<T, E> =
    | { ok: true; value: T }
    | { ok: false; error: E };

/** Helper: construct an Ok result. */
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

/** Helper: construct an Err result. */
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

// =============================================================================
// AuthError — the ways auth can fail at the port boundary
// =============================================================================

/**
 * Discriminated by `code` so exhaustive switches in the user-facing
 * error catalog catch missing cases at compile time.
 *
 * Adding a new variant requires updating the message catalog (Step 5
 * of the migration plan) — that's a feature, not a bug.
 *
 * Variants split by lifecycle phase:
 *   - **Pre-flight / state errors**: `not-signed-in`, `hydrating`,
 *     `refresh-failed`, `session-lost`.
 *   - **Sign-in errors**: `invalid-credential` (wrong OTP, invalid
 *     phone), `bot-check-failed`, `rate-limited`, and the
 *     catch-all `internal-error` (everything else the adapter can't
 *     classify into a known code).
 *   - **Configuration errors**: `verification-misconfigured` — the
 *     verification backend is not usable (missing Twilio Verify service,
 *     unallowlisted domain, etc.).
 *
 * Adapters round-trip their errors through this schema (Step 2 of the
 * migration), so any error path an adapter can produce MUST map to
 * one of these codes — otherwise the validation throws at the adapter
 * boundary and we lose the original error.
 */
export const AuthErrorSchema = z.discriminatedUnion('code', [
    z.object({
        code: z.literal('not-signed-in'),
    }),
    z.object({
        code: z.literal('hydrating'),
    }),
    z.object({
        code: z.literal('refresh-failed'),
        /** Underlying error message — for logs, not user-facing. */
        cause: z.string(),
    }),
    z.object({
        code: z.literal('session-lost'),
    }),
    z.object({
        code: z.literal('verification-misconfigured'),
        /** Underlying error message — for logs + diagnostic display. */
        cause: z.string(),
    }),
    z.object({
        /** The backend refused the bot check. Trying again runs a new one. */
        code: z.literal('bot-check-failed'),
    }),
    z.object({
        code: z.literal('invalid-credential'),
        /**
         * Which credential the adapter rejected — `'phone'` for an
         * invalid phone number format, `'code'` for a wrong OTP,
         * `'token'` for a malformed/expired auth token, `'handle'` for
         * an AT Protocol handle that doesn't resolve to a DID. The
         * message catalog uses this to pick the right user-facing copy.
         */
        which: z.enum(['phone', 'code', 'token', 'handle']),
        /**
         * Server-authored specifics for this one rejection, when the server
         * knows more than the catalog can. The catalog copy is static by
         * design, so it can only ever say "we couldn't find that account" —
         * it cannot say "did you mean bbthorson.bsky.social?", which is the
         * sentence that actually resolves the user's problem. Optional, and
         * the catalog message stands alone when it's absent.
         */
        detail: z.string().optional(),
    }),
    z.object({
        code: z.literal('rate-limited'),
        /**
         * Optional retry hint — seconds until the user can try again.
         * Omitted when the adapter can't surface a precise window
         * (Firebase Auth usually doesn't return one).
         */
        retryAfterSeconds: z.number().optional(),
    }),
    z.object({
        /**
         * The credential (phone number) is already linked to a different
         * account. Thrown by `confirmLinkPhone` when the OTP is valid but
         * the resulting credential belongs to a different Firebase user.
         * Firebase error codes: `auth/credential-already-in-use`,
         * `auth/provider-already-linked`.
         */
        code: z.literal('credential-in-use'),
    }),
    z.object({
        /**
         * The credential checked out, but this account may not sign in: an
         * operator `disabled` it, or its owner `deactivated` it. Retrying never
         * helps, so the catalog points at support instead. The BFF answers 403
         * with `account_disabled` or `account_deactivated`.
         */
        code: z.literal('account-unavailable'),
        reason: z.enum(['disabled', 'deactivated']),
    }),
    z.object({
        /**
         * The phone number's country calling code is not enabled for SMS OTP
         * verification (BFF emits `UNSUPPORTED_COUNTRY`).
         */
        code: z.literal('unsupported-country'),
    }),
    z.object({
        /**
         * The number is real, but a verification text cannot reach it:
         * `landline` (Twilio 60205), or `blocked`, meaning Twilio refused this
         * destination for now (Fraud Guard, Geo Permissions, an account
         * review). Neither clears on retry, so the catalog points at the
         * other way in instead. The BFF emits `SMS_LANDLINE` / `SMS_BLOCKED`
         * (`apps/vox-pop-api/src/lib/twilio-verify-errors.ts`).
         */
        code: z.literal('sms-undeliverable'),
        reason: z.enum(['landline', 'blocked']),
    }),
    z.object({
        /**
         * Catch-all for adapter errors that don't fit a more specific
         * code. Carries the underlying message for logs and diagnostic
         * display, but should be USED SPARINGLY — every recurring
         * shape should get its own code so the message catalog can
         * give the user actionable copy.
         */
        code: z.literal('internal-error'),
        cause: z.string(),
        /**
         * The BFF's request id, when the failure came back from it. The
         * catalog shows a short form next to the generic message so a
         * screenshot is enough to find the server's log line.
         */
        requestId: z.string().optional(),
    }),
]);

export type AuthError = z.infer<typeof AuthErrorSchema>;

// =============================================================================
// AuthState — the auth subsystem's state machine
// =============================================================================

/**
 * Discriminated by `status` — exhaustively matches via TypeScript
 * narrowing. Collapses the three racing readiness signals
 * (`loading: boolean`, `user: User | null`, `authService.currentUser`)
 * into one canonical shape.
 *
 * Adapter-specific user fields can be added later as new variants or
 * via discriminated extension — keep this surface minimal until a
 * real need emerges. Resist the temptation to mirror `firebase.User`
 * here; only the fields ReplyDot / AuthGate / SettingsForm actually
 * read should land in the canonical user shape.
 */
export const AuthStateSchema = z.discriminatedUnion('status', [
    z.object({
        status: z.literal('hydrating'),
        // No user yet — adapter is restoring from persistent storage
        // (Firebase IndexedDB, an AT Proto session blob, etc.) or
        // waiting on its first state callback.
    }),
    z.object({
        status: z.literal('signed-in'),
        user: z.object({
            uid: z.string(),
            phoneNumber: z.string().nullable(),
            /**
             * The AT Protocol handle of a replier who signed in with AT
             * Protocol rather than an SMS code, so the capture surface can say
             * who they are signed in as. Optional: only the responder adapter
             * populates it.
             */
            atprotoHandle: z.string().nullable().optional(),
            // Add fields here ONLY when a consumer explicitly needs
            // them — adding speculatively grows the surface and forces
            // every adapter to populate fields it might not have.
        }),
    }),
    z.object({
        status: z.literal('signed-out'),
        // No user. Distinct from `hydrating` so consumers can render
        // sign-in UI without flicker — once the adapter knows the user
        // isn't signed in, it commits to that state immediately.
    }),
    z.object({
        status: z.literal('refresh-failed'),
        /**
         * The uid we had before refresh failed — kept for analytics /
         * diagnostic display only. Recovery requires fresh sign-in;
         * callers should treat this as effectively signed-out for UI
         * purposes (e.g. show "Sign in again" copy).
         *
         * Nullable because some failure paths can't recover the
         * pre-failure uid — corrupted local storage, a cleared session
         * in another tab, an adapter that observes the refresh failure
         * before it has access to the previous identity. Emitters that
         * DO know the uid should populate it; emitters that don't
         * MUST emit `null` rather than omitting the field (Zod would
         * reject an omission).
         */
        lastKnownUid: z.string().nullable(),
        /** Underlying error message — for logs, not user-facing. */
        error: z.string(),
    }),
]);

export type AuthState = z.infer<typeof AuthStateSchema>;

// =============================================================================
// AuthPort — the canonical interface adapters implement
// =============================================================================

/**
 * Options for the sign-in surface. Variants discriminate via the `method`
 * field so adapters can refuse methods they don't implement at the type level.
 *
 * `phone-otp` names the USER-FACING method — "we text you a six-digit code" —
 * not the service that delivers it. It was called `firebase-phone` until the
 * provider stopped being a single thing: apps/web and apps/mobile sign in
 * through Firebase phone auth, while apps/public goes to the BFF's Twilio
 * Verify endpoints. Adapters, not the port, know which. Keep new variants
 * named after what the user does (`did-oauth`, `passkey`), because a vendor in
 * a discriminant becomes a lie the moment the vendor changes and every call
 * site has to keep asserting it.
 *
 * The `method`-discriminated shape was chosen over per-adapter `signIn`
 * methods because it keeps the port singular (one `signIn`, one
 * `confirmSignIn`) at the cost of forcing each adapter to handle
 * unsupported methods explicitly — usually by returning
 * `err({ code: 'not-implemented-by-adapter' })` (a code that may need
 * adding to `AuthError` in Step 8 when DID-OAuth lands).
 */
export type SignInOptions =
    | {
          method: 'phone-otp';
          phoneNumber: string;
          /**
           * Bot-mitigation token, when the adapter's backend asks for one
           * (the BFF checks Cloudflare Turnstile if it is configured).
           * Optional because the check is off until both keys are set.
           */
          captchaToken?: string;
      }
    | {
          /** Initiates an AT Protocol OAuth redirect. Returns a `redirectUrl` to navigate to. */
          method: 'did-oauth';
          handle: string;
      };

/**
 * Result of `signIn` — for phone auth this is the confirmation handle
 * that `confirmSignIn` consumes. For future DID flows this could be a
 * redirect URL the caller navigates to.
 */
export type SignInResult =
    | { method: 'phone-otp'; confirmationId: string }
    | { method: 'did-oauth'; redirectUrl: string };

/**
 * Options for `confirmSignIn`. Discriminated to match `SignInResult`.
 */
export type ConfirmSignInOptions =
    | { method: 'phone-otp'; confirmationId: string; code: string }
    // Future: { method: 'did-oauth'; ... }
    ;

/**
 * Options for `linkPhone` — sends an OTP to a phone number to bind it to
 * the *currently signed-in* account. Distinct from `signIn({ method:
 * 'phone-otp' })`, which authenticates a (possibly new) user.
 */
export interface LinkPhoneOptions {
    phoneNumber: string;
}

/** Options for `confirmLinkPhone` — the OTP plus the handle from `linkPhone`. */
export interface ConfirmLinkPhoneOptions {
    confirmationId: string;
    code: string;
}

/**
 * The canonical auth port. All implementations satisfy this contract;
 * consumers depend on it (not on concrete adapters).
 *
 * Lifecycle methods return `Result<T, AuthError>` so failure is part
 * of the type signature. Reactive state is observable via
 * `subscribe` + synchronously readable via `getState`.
 */
export interface AuthPort {
    // -------------------------------------------------------------------------
    // Reactive state
    // -------------------------------------------------------------------------

    /**
     * Subscribe to state changes. Returns an unsubscribe function.
     * The callback fires with the current state immediately on
     * subscription, then again on every state transition.
     */
    subscribe(callback: (state: AuthState) => void): () => void;

    /**
     * Synchronously read the current state. Useful inside event
     * handlers where awaiting `whenReady` is overkill — the caller
     * is OK with `hydrating` as a possible answer.
     */
    getState(): AuthState;

    /**
     * Settles once when the auth subsystem has determined its initial
     * answer (not `hydrating`). Replaces the racing `loading: boolean`
     * + `user: User | null` + `authService.currentUser` signals with
     * one canonical promise.
     *
     * Subsequent state changes (sign-out, refresh-failed, mid-session
     * sign-in) are observed via `subscribe`. This promise does NOT
     * resolve again on later transitions — it captures the initial-load
     * answer only.
     *
     * Returns `Result<AuthState, AuthError>` rather than throwing on
     * timeout. The port avoids throws everywhere else (every other
     * lifecycle method returns `Result`); making `whenReady` the lone
     * exception would force callers to mix `try`/`catch` with
     * `Result.ok` checks. On timeout, returns
     * `err({ code: 'hydrating' })` so the caller can show a
     * "still loading…" UI rather than hanging indefinitely.
     *
     * @param timeoutMs Defaults to 10000.
     */
    whenReady(timeoutMs?: number): Promise<Result<AuthState, AuthError>>;

    // -------------------------------------------------------------------------
    // Token retrieval — Result-typed, never returns null silently
    // -------------------------------------------------------------------------

    /**
     * Fetch a token for the currently signed-in user.
     *
     * `forceRefresh` is OPT-IN, not default. The current Firebase
     * adapter passes `forceRefresh: true` on every protected call —
     * pays a 200ms–3s round-trip even when the cached token is valid.
     * The 401-retry path in the API client is the only legitimate
     * force-refresh case (Step 4 of the migration plan drops the
     * other call site).
     *
     * Returns:
     *   - `ok(token)` on success
     *   - `err({ code: 'not-signed-in' })` if no user
     *   - `err({ code: 'hydrating' })` if the adapter hasn't settled
     *   - `err({ code: 'refresh-failed', cause })` if refresh threw
     *   - `err({ code: 'session-lost' })` if the user signed out
     *     mid-call (rare race during cross-tab logout)
     */
    getToken(opts?: { forceRefresh?: boolean }): Promise<Result<string, AuthError>>;

    // -------------------------------------------------------------------------
    // Lifecycle — sign-in / confirm / sign-out
    // -------------------------------------------------------------------------

    /**
     * Begin a sign-in. For `phone-otp`, this sends the code (via whichever
     * provider the adapter is wired to) and returns a confirmation handle. The caller then prompts the user
     * for the code and calls `confirmSignIn`.
     */
    signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>>;

    /**
     * Complete a sign-in started via `signIn`. On success, the adapter
     * transitions state to `signed-in` and emits via `subscribe`.
     */
    confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>>;

    /**
     * Sign out. Transitions state to `signed-out`. Adapter-specific
     * cleanup (clearing Firebase IndexedDB, the server-side session
     * cookie, etc.) is the adapter's responsibility.
     */
    signOut(): Promise<Result<void, AuthError>>;

    // -------------------------------------------------------------------------
    // Credential linking — bind an additional credential to the CURRENT user
    // (state-preserving; the user stays signed in)
    // -------------------------------------------------------------------------

    /**
     * Send an OTP to bind `phoneNumber` to the currently signed-in
     * account (e.g. a creator adding a phone in Settings). Distinct from
     * `signIn({ method: 'phone-otp' })`, which authenticates a user —
     * this links and leaves the existing session intact. Returns a
     * confirmation handle for `confirmLinkPhone`. `err({ code:
     * 'not-signed-in' })` if there's no current user to link to.
     */
    linkPhone(opts: LinkPhoneOptions): Promise<Result<{ confirmationId: string }, AuthError>>;

    /**
     * Complete a `linkPhone` by confirming the OTP. On success the phone
     * credential is bound to the current user (no state transition — the
     * same user stays signed in, now with a phone number).
     */
    confirmLinkPhone(opts: ConfirmLinkPhoneOptions): Promise<Result<void, AuthError>>;
}
