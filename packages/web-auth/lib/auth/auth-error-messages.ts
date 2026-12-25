/**
 * Canonical user-facing copy for every `AuthError`.
 *
 * Step 5 of `specs/drafts/auth-finalization-plan.md` (§ Phase A). This is
 * the single source of truth that replaces the fragmented auth-failure
 * strings previously scattered across components ("Authentication not
 * ready", "Session expired. Please refresh the page…", "Your session has
 * expired…", etc.).
 *
 * ## The exhaustiveness canary
 *
 * `describeAuthError` switches exhaustively on `AuthError.code`. The
 * `default` branch assigns the narrowed `error` to `never`, so if a new
 * variant is ever added to `AuthErrorSchema` (in
 * `packages/core/ports/auth-port.ts`) WITHOUT a message mapping here, the
 * TypeScript build fails. That compile error is the feature: it forces a
 * deliberate copy + recovery-action decision for every new failure mode,
 * rather than letting a new error fall through to a generic string.
 *
 * ## Scope boundary
 *
 * This catalog lives in apps/web and serves apps/web consumers. The
 * portable `ReplyDot` in `packages/brand-ui` deliberately keeps its own
 * inline strings — brand-ui takes no `@antiphony/core` / apps/web dependency
 * (see `packages/brand-ui/src/ports.ts`), and coupling it to this catalog
 * would break that carve-out. "Failed to send reply." is likewise NOT here
 * — it's a generic submit/network failure, not an `AuthError`.
 */

import type { AuthError } from '@vox-pop/web-auth/ports/auth-port';

/**
 * Coarse recovery action a surface can key off to pick the right
 * affordance (a "Sign in" button vs a "Try again" button vs a disabled
 * spinner). Intentionally small — it's a hint for the UI, not a full
 * routing spec.
 *
 *   - `sign-in`         — the user must (re-)authenticate; show a sign-in CTA.
 *   - `refresh`         — a transient/input issue; let the user retry the action.
 *   - `wait`            — back off and retry shortly (still loading, or rate-limited).
 *   - `contact-support` — a configuration problem the user can't fix themselves.
 */
export type AuthErrorRecovery = 'sign-in' | 'refresh' | 'wait' | 'contact-support';

interface AuthErrorMessage {
    /** User-facing copy. Complete sentence(s), ready to render. */
    message: string;
    /** What the user should do next. Drives the recovery affordance. */
    recovery: AuthErrorRecovery;
}

/**
 * Compile-time exhaustiveness guard with a runtime safety net.
 *
 * The `never` parameter type is the canary: if a `switch` reaches its
 * `default` with a value that isn't `never` (a code/`which` we forgot to
 * map), passing it here fails the build. But unlike a bare
 * `const _x: never = value` followed by `return _x`, this returns a real
 * `AuthErrorMessage` — so if an *unvalidated* value somehow reaches a
 * `default` at runtime (e.g. an `AuthError`-shaped object deserialized
 * without passing through `AuthErrorSchema`), callers still get usable
 * copy instead of the raw error object. It never throws; a catalog lookup
 * crashing would defeat its own purpose.
 */
function assertNever(_value: never): AuthErrorMessage {
    return { message: 'Something went wrong. Please try again.', recovery: 'refresh' };
}

/** First segment of a UUID request id; the whole id if it is not one. */
function shortRef(requestId: string): string {
    return requestId.split('-')[0] || requestId;
}

/**
 * Map an `AuthError` to its user-facing message + recovery action.
 *
 * Exhaustive over `AuthError.code` (and, for `invalid-credential`, over
 * `which`) — see the "exhaustiveness canary" note above.
 */
export function describeAuthError(error: AuthError): AuthErrorMessage {
    switch (error.code) {
        case 'not-signed-in':
            return {
                message: 'Please sign in to continue.',
                recovery: 'sign-in',
            };
        case 'hydrating':
            return {
                message: 'Authentication is still loading. Please try again in a moment.',
                recovery: 'wait',
            };
        case 'refresh-failed':
            // `cause` is intentionally NOT surfaced — it's for logs. The user
            // just needs to know the session ended and how to recover.
            return {
                message: 'Your session expired. Please sign in again to continue.',
                recovery: 'sign-in',
            };
        case 'session-lost':
            return {
                message: 'Your session was lost. Please sign in again.',
                recovery: 'sign-in',
            };
        case 'verification-misconfigured':
            return {
                message:
                    'Phone verification isn’t configured for this site. Please contact the site owner.',
                recovery: 'contact-support',
            };
        case 'bot-check-failed':
            return {
                message:
                    'The security check didn’t finish. Please try again. If it keeps failing, turn off any content blocker for this page.',
                recovery: 'refresh',
            };
        case 'invalid-credential':
            switch (error.which) {
                case 'phone':
                    return {
                        message: 'That phone number doesn’t look right. Please check it and try again.',
                        recovery: 'refresh',
                    };
                case 'code':
                    return {
                        message: 'That code didn’t match. Please re-enter it and try again.',
                        recovery: 'refresh',
                    };
                case 'token':
                    return {
                        message: 'Your sign-in expired or was invalid. Please sign in again.',
                        recovery: 'sign-in',
                    };
                case 'handle':
                    return {
                        // Prefer the server's specifics when it sent them: it
                        // knows which handle failed and can suggest the fix
                        // (`.bsky.app` → `.bsky.social`, the common mix-up).
                        // The static line is the floor, not the ceiling.
                        //
                        // "that account", not "that Bluesky account": handle
                        // resolution is PDS-agnostic, so this same line greets a
                        // typo'd handle on a self-hosted server, where naming
                        // Bluesky would point at a service the user never used.
                        // The example handle stays `you.bsky.social` — it is
                        // where nearly every account is, and a concrete example
                        // teaches the "full domain" rule better than a generic
                        // one does.
                        message:
                            error.detail ??
                            'We couldn’t find that account. Handles include the full domain — e.g. you.bsky.social.',
                        recovery: 'refresh',
                    };
                default:
                    // Canary for the inner `which` union + runtime fallback.
                    return assertNever(error.which);
            }
        case 'credential-in-use':
            return {
                message: 'That phone number is already linked to a different account. Please use a different number.',
                recovery: 'refresh',
            };
        case 'rate-limited':
            return {
                message: error.retryAfterSeconds
                    ? `Too many attempts. Please try again in ${error.retryAfterSeconds}s.`
                    : 'Too many attempts. Please wait a moment and try again.',
                recovery: 'wait',
            };
        case 'account-unavailable':
            return {
                message:
                    error.reason === 'deactivated'
                        ? 'This account was deactivated. Contact support if you want it restored.'
                        : 'This account has been disabled. Contact support if you think this is a mistake.',
                recovery: 'contact-support',
            };
        case 'unsupported-country':
            return {
                message: 'SMS verification is not currently available for that country code. Try signing in with Bluesky instead.',
                recovery: 'refresh',
            };
        case 'sms-undeliverable':
            // Both point at the other way in: a retry cannot fix either one.
            return error.reason === 'landline'
                ? {
                      message:
                          'That number can’t receive texts. Use a mobile number, or sign in with Bluesky instead.',
                      recovery: 'refresh',
                  }
                : {
                      message:
                          'We can’t send a code to that number right now. Try a different number, or sign in with Bluesky instead.',
                      recovery: 'refresh',
                  };
        case 'internal-error':
            // `cause` stays in logs; the user gets a clean generic line. The
            // request id, when there is one, is shown in short form: the first
            // segment of the BFF's UUID is enough to find the log line, and
            // short enough to read off a phone screenshot.
            return {
                message: error.requestId
                    ? `Something went wrong. Please try again. (Ref ${shortRef(error.requestId)})`
                    : 'Something went wrong. Please try again.',
                recovery: 'refresh',
            };
        default:
            // Canary: a new AuthError code without a mapping above fails to
            // compile here; at runtime, falls back to a usable message.
            return assertNever(error);
    }
}
