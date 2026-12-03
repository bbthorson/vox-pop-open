import type { MiddlewareHandler } from 'hono';
import type { SessionAudience } from '@vox-pop/shared';
import { sessionVerifier, type VerifiedSession } from '../lib/auth/session-verifier.js';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';
import { tagEffect } from '../lib/route-effects.js';
import { getAccountBlock } from '../lib/ports/bindings.js';
import type { ErrorCode } from '../lib/error-codes.js';

/** Both 401s below: no credential, or one that does not verify. */
const UNAUTHENTICATED = 'unauthenticated' satisfies ErrorCode;

/**
 * Auth bridge middleware for the Vox Pop BFF. Ported verbatim from the
 * deleted `apps/core-api` (Stream 4 E2). Two variants:
 *
 *   - `optionalAuth()` — reads `Authorization: Bearer <token>` if present,
 *     verifies via `sessionVerifier`, and attaches the viewer uid to
 *     `c.var.viewerUid`. Absent or invalid tokens produce `viewerUid = null`
 *     (no error). Use on endpoints that have a public path and an
 *     owner-aware branch.
 *
 *   - `requireAuth()` — same as above but returns 401 if the header is
 *     missing or the token is invalid. Use on endpoints that require
 *     an authenticated viewer.
 *
 * The token is a Vox Pop session JWT — the only credential this service
 * accepts, from every client. It was once "a Firebase ID token or a Firebase
 * session cookie value", and later "a session JWT or an opaque `vps_` token";
 * `session-verifier.ts` records what each removal bought.
 *
 * ## Context shape
 *
 * After either middleware runs:
 *   - `c.get('viewerUid'): string | null` — authenticated user's uid, or null.
 *   - `c.get('viewerSession'): VerifiedSession | null` — full decoded
 *     token, including custom claims (e.g. `currentOrg`). Use when a
 *     handler needs claims beyond the uid.
 */

declare module 'hono' {
    interface ContextVariableMap {
        /** Authenticated user's uid, or null when anonymous. Set by auth middleware. */
        viewerUid: string | null;
        /** Full verified session with custom claims, or null when anonymous. */
        viewerSession: VerifiedSession | null;
    }
}

/**
 * Extract a bearer token from the `Authorization` header. Returns null
 * when the header is absent or malformed (doesn't start with `Bearer `).
 * Deliberately strict: case-sensitive `Bearer ` prefix matches the RFC
 * 6750 convention that most clients use.
 */
/**
 * The tier every route accepts unless it says otherwise.
 *
 * Deliberately the narrow one. See {@link requireAuth} for why the default
 * rather than an allowlist is where this had to go.
 */
const DEFAULT_AUDIENCES: readonly SessionAudience[] = ['creator'];

function extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const prefix = 'Bearer ';
    if (!authHeader.startsWith(prefix)) return null;
    const token = authHeader.slice(prefix.length).trim();
    return token || null;
}

/**
 * Set anonymous viewer state on the context. Extracted because both
 * middlewares need it on the no-token-present branch (optionalAuth
 * always; requireAuth only for the subsequent 401 response path, where
 * handlers shouldn't see stale auth state if they read `c.var` defensively).
 */
function setAnonymous(
    c: Parameters<MiddlewareHandler>[0],
): void {
    c.set('viewerUid', null);
    c.set('viewerSession', null);
}

/**
 * Optional auth — never errors; just decorates the context.
 *
 * Tagged `auth-optional` with its audiences, so `createAppRoute` knows NOT to
 * document a 401 here and can still emit which tiers the route honours (see
 * `lib/route-effects.ts`).
 */
export const optionalAuth = (options: RequireAuthOptions = {}): MiddlewareHandler => {
    const audiences = options.audiences ?? DEFAULT_AUDIENCES;

    return tagEffect(async (c, next) => {
        const token = extractBearer(c.req.header('authorization'));
        if (!token) {
            setAnonymous(c);
            return next();
        }

        try {
            const session = await sessionVerifier.verifyToken(token);
            if (!audiences.includes(session.audience)) {
                // ANONYMOUS, not 403 — the route has a public branch and that is
                // the honest answer for a tier that may not have the viewer one.
                //
                // This matters more than it looks. These routes hand an owner
                // the owner-tier view of their own content, and a responder
                // session is minted for whatever uid owns the phone number that
                // received the OTP — which is a CREATOR's uid whenever they have
                // linked their phone. Without this, that 12-hour token read the
                // creator's own prompts at owner tier through the public route,
                // which is the same escalation `requireAuth` refuses one
                // function below, arriving by the door marked optional.
                logger.info(
                    {
                        requestId: c.get('requestId'),
                        audience: session.audience,
                        allowed: audiences,
                        path: c.req.path,
                    },
                    '[auth] optional-auth session audience not permitted; treating as anonymous',
                );
                setAnonymous(c);
                return next();
            }
            c.set('viewerUid', session.uid);
            c.set('viewerSession', session);
        } catch (err) {
            // Invalid token on an optional-auth route means "treat as
            // anonymous" — not a 401. This matches apps/web's behavior:
            // a stale/expired cookie doesn't block a public endpoint.
            logger.debug(
                { err, requestId: c.get('requestId') },
                '[auth] optional-auth token verification failed; treating as anonymous',
            );
            setAnonymous(c);
        }

        return next();
    }, { kind: 'auth-optional', audiences });
};

/**
 * Which session tiers a route accepts. See {@link requireAuth}.
 */
export interface RequireAuthOptions {
    /**
     * Session audiences allowed through. Defaults to `['creator']`.
     *
     * Pass `['creator', 'responder']` only on a route a phone-verified
     * responder genuinely needs. There are three today, and each one is
     * annotated at its call site with why.
     */
    audiences?: readonly SessionAudience[];
}

/**
 * Required auth — 401 on missing header OR invalid token, 403 when the
 * credential's tier is not one this route accepts. Response shape follows the
 * error-handler middleware's format so clients can consume both
 * transport-level and handler-level auth failures the same way.
 *
 * ## Why the default is creator-only
 *
 * `packages/shared/auth-tokens.ts` has said since credential collapse that a
 * responder "can never reach a creator's inbox". Until now that was enforced
 * only by apps/web's own RSC verifier — the BFF verified against
 * `ALL_SESSION_AUDIENCES` and no route or middleware read `.audience`, so a
 * 12-hour responder token minted from a phone OTP was accepted on the reply
 * feed, search, download, profile edits, organisations, connectors and people.
 * Whoever received SMS for a creator's linked number could read that creator's
 * whole inbox, with nothing server-side able to revoke it.
 *
 * The default is the fix, not the allowlist. Enumerating creator routes would
 * have left every route added afterwards open until someone remembered; this
 * way a new route is closed to responders unless its author says otherwise,
 * which is the direction that fails safe. `VerifiedSession.audience` is total
 * (see `lib/identity/ports.ts`), so there is no "unknown tier" case to decide.
 *
 * Tagged `auth-required` so `createAppRoute` documents the 401 and the 403
 * automatically (see `lib/route-effects.ts`).
 */
export const requireAuth = (options: RequireAuthOptions = {}): MiddlewareHandler => {
    const audiences = options.audiences ?? DEFAULT_AUDIENCES;

    return tagEffect(async (c, next) => {
        const token = extractBearer(c.req.header('authorization'));
        if (!token) {
            setAnonymous(c);
            return c.json(errorEnvelope(c, 'Authentication required', { code: UNAUTHENTICATED }), 401);
        }

        let session: VerifiedSession;
        try {
            session = await sessionVerifier.verifyToken(token);
        } catch (err) {
            setAnonymous(c);
            logger.info(
                { err, requestId: c.get('requestId') },
                '[auth] required-auth token verification failed',
            );
            return c.json(errorEnvelope(c, 'Invalid or expired session', { code: UNAUTHENTICATED }), 401);
        }

        if (!audiences.includes(session.audience)) {
            // 403, not 401: the credential is valid and the holder is known —
            // this tier simply may not be here, and re-authenticating as the
            // same tier would not help. Logged at `warn` because on a
            // creator-only route it is either a client bug or someone walking
            // a responder token across the surface, and both are worth seeing.
            //
            // The uid is deliberately NOT echoed to the caller; the message
            // names the tiers so a first-party client can tell this apart from
            // an ownership 403 without a round trip to a human.
            logger.warn(
                {
                    requestId: c.get('requestId'),
                    uid: session.uid,
                    audience: session.audience,
                    allowed: audiences,
                    method: c.req.method,
                    path: c.req.path,
                },
                '[auth] session audience is not permitted on this route',
            );
            setAnonymous(c);
            return c.json(
                errorEnvelope(
                    c,
                    `This endpoint requires a ${audiences.join(' or ')} session`,
                    { code: 'audience_not_permitted' satisfies ErrorCode },
                ),
                403,
            );
        }

        // A responder token lives 12 hours with no refresh to revoke, so an
        // operator's disable (`setUserDisabled`) would otherwise not bite until
        // it expired. Creator tokens skip this: they last 15 minutes and their
        // renewal is already cut, and a read per creator request is the cost
        // the offline verifier exists to avoid. Responder routes are few and
        // write-shaped, so one indexed read each is cheap.
        //
        // Fails open, logged: a database blip must not become a reply outage,
        // and the worst case is the 12 hours the token had anyway.
        if (session.audience === 'responder') {
            let block: Awaited<ReturnType<typeof getAccountBlock>> = null;
            try {
                block = await getAccountBlock(session.uid);
            } catch (err) {
                logger.error(
                    { err, requestId: c.get('requestId'), uid: session.uid },
                    '[auth] account-block check failed; allowing the responder session',
                );
            }
            if (block) {
                setAnonymous(c);
                return c.json(
                    errorEnvelope(
                        c,
                        block === 'deactivated'
                            ? 'This account was deactivated. Contact support to restore it.'
                            : 'This account has been disabled',
                        { code: block === 'deactivated' ? 'account_deactivated' : ('account_disabled' satisfies ErrorCode) },
                    ),
                    403,
                );
            }
        }

        c.set('viewerUid', session.uid);
        c.set('viewerSession', session);

        return next();
    }, { kind: 'auth-required', audiences });
};
