import type { MiddlewareHandler } from 'hono';
import { sessionVerifier } from '../lib/auth/session-verifier.js';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

/**
 * Auth bridge for the relationships service. Mirrors core-api's `requireAuth` —
 * every people-enrichment route is per-viewer and requires an authenticated
 * uid, so relationships only needs the required variant (no optional/public path).
 *
 * The token may be a Firebase ID token (browser `authenticatedApi`, mobile)
 * or a Firebase session cookie (apps/web RSC); `sessionVerifier` tries both.
 *
 * After the middleware runs:
 *   - `c.get('viewerUid'): string | null` — the authenticated uid (or null).
 *   - `c.get('viewerSession'): VerifiedSession | null` — full decoded token.
 */

declare module 'hono' {
    interface ContextVariableMap {
        viewerUid: string | null;
        viewerSession: import('../lib/auth/session-verifier.js').VerifiedSession | null;
    }
}

function extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const prefix = 'Bearer ';
    if (!authHeader.startsWith(prefix)) return null;
    const token = authHeader.slice(prefix.length).trim();
    return token || null;
}

/** Required auth — 401 on missing header OR invalid token. */
export const requireAuth = (): MiddlewareHandler => {
    return async (c, next) => {
        const token = extractBearer(c.req.header('authorization'));
        if (!token) {
            c.set('viewerUid', null);
            c.set('viewerSession', null);
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }

        try {
            const session = await sessionVerifier.verifyToken(token);
            c.set('viewerUid', session.uid);
            c.set('viewerSession', session);
        } catch (err) {
            c.set('viewerUid', null);
            c.set('viewerSession', null);
            logger.info(
                { err, requestId: c.get('requestId') },
                '[auth] required-auth token verification failed',
            );
            return c.json(errorEnvelope(c, 'Invalid or expired session'), 401);
        }

        return next();
    };
};
