/**
 * StubAuthAdapter — the no-auth implementation of `AuthPort`.
 *
 * Step 3 of `specs/drafts/auth-finalization-plan.md` (§ Phase A). It is the
 * explicit, predictable replacement for the throwing-proxy `stubContextValue`
 * that `FirebaseAuthProvider.tsx` falls back to today on routes that don't
 * mount the provider (marketing pages, the `/@handle` public profile, and
 * other anonymous surfaces).
 *
 * ## Why a real adapter instead of a throwing proxy
 *
 * The legacy stub answers auth reads with throwing proxies, so a component
 * that drifts onto an anonymous route and touches auth crashes with an
 * opaque error (the `AppLayout` auth-context trap — see the
 * `project_applayout_auth_trap.md` memory). The stub adapter instead
 * commits immediately to a `signed-out` state: reads succeed and return a
 * sensible answer, and the lifecycle methods fail with a *typed*
 * `not-signed-in` error the caller can branch on — no surprise throws.
 *
 * ## Zero Firebase footprint
 *
 * Crucially, this file imports nothing from `firebase/*`. That's the whole
 * point: anonymous routes get a working `AuthPort` without paying the
 * ~200kB Firebase SDK chunk (PR #397). Step 6 injects this adapter on
 * anonymous layouts (root default) and the `FirebaseAuthAdapter` on
 * authenticated ones via `<AuthAdapterScope>`.
 *
 * The adapter is stateless and immutable — `INSTANCE` is a shareable
 * singleton; there's no per-mount state to isolate.
 */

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
} from '@vox-pop/core/ports/auth-port';

/** The single state the stub ever reports — anonymous, and settled. */
const SIGNED_OUT: AuthState = { status: 'signed-out' };

/**
 * Every fallible call resolves to this. The surface has no auth capability,
 * and the honest reason is "you are not (and cannot be) signed in here" —
 * which is exactly what `not-signed-in` means. Callers on anonymous routes
 * either don't call these at all, or branch on the typed error and render
 * sign-in affordances.
 */
const NOT_SIGNED_IN: AuthError = { code: 'not-signed-in' };

export class StubAuthAdapter implements AuthPort {
    /** Shared singleton — the stub is stateless, so one instance suffices. */
    static readonly INSTANCE = new StubAuthAdapter();

    subscribe(callback: (state: AuthState) => void): () => void {
        // Fire once with the settled state (matching the port contract that
        // `subscribe` emits immediately), then never again — the stub never
        // transitions.
        callback(SIGNED_OUT);
        return () => {
            /* no-op: nothing to unsubscribe */
        };
    }

    getState(): AuthState {
        return SIGNED_OUT;
    }

    // Parameters are declared (and `_`-prefixed) to mirror the `AuthPort`
    // signatures exactly even though the stub ignores them — the contract
    // shape stays legible at the call site.
    whenReady(_timeoutMs?: number): Promise<Result<AuthState, AuthError>> {
        // Always settled — there's no hydration to wait on, so anonymous
        // surfaces get an instant, definitive answer (no 10s timeout hang).
        return Promise.resolve(ok(SIGNED_OUT));
    }

    getToken(_opts?: { forceRefresh?: boolean }): Promise<Result<string, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    getRecaptchaVerifier(): Promise<Result<RecaptchaVerifierLike, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    signIn(_opts: SignInOptions): Promise<Result<SignInResult, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    confirmSignIn(_opts: ConfirmSignInOptions): Promise<Result<void, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    isEmailSignInLink(_url: string): boolean {
        // The stub has no email-link concept — anonymous surfaces never
        // complete a magic-link sign-in.
        return false;
    }

    linkPhone(_opts: LinkPhoneOptions): Promise<Result<{ confirmationId: string }, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    confirmLinkPhone(_opts: ConfirmLinkPhoneOptions): Promise<Result<void, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }

    signOut(): Promise<Result<void, AuthError>> {
        return Promise.resolve(err(NOT_SIGNED_IN));
    }
}

/** Convenience handle to the shared stub instance. */
export const stubAuthAdapter = StubAuthAdapter.INSTANCE;
