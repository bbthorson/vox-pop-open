import type { MiddlewareHandler } from 'hono';
import { errorEnvelope } from '../lib/error-envelope.js';

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * Raw user bearer token (without the "Bearer " prefix), stashed
         * by `requireUserBearer()` for downstream forwarding to the BFF.
         * Telephony never verifies this token — the BFF does. Treat it
         * as a pass-through credential.
         */
        userBearer: string;
    }
}

/**
 * Telephony user-bearer middleware.
 *
 * Confirms that an `Authorization: Bearer <token>` header is present on
 * the request and stashes the token (without the `Bearer ` prefix) on
 * `c.var.userBearer` for downstream use. **Does NOT verify** that the
 * token is a valid Firebase ID token / session cookie — that check is
 * the BFF's responsibility (telephony has no firebase-admin import).
 *
 * This is a PRESENCE check only, and on its own it authenticates
 * nothing: the dashboard's browser now calls these routes directly
 * (the apps/web `protectedRoute` proxy that used to pre-verify the
 * session is gone), so the header is attacker-controlled. What makes
 * it safe on most routes is that the bearer is a pass-through
 * credential — telephony forwards it to the BFF, the BFF verifies it,
 * and a forged one dies there with the request.
 *
 * That argument only holds for routes that actually call the BFF. A
 * route that never does (phone-lookup) or that needs a uid it can
 * trust for a system-auth write (call-forwarding setup + verify) must
 * additionally mount `requireVerifiedUser()`, which resolves the
 * bearer to a uid via the BFF. See that middleware.
 */
export const requireUserBearer = (): MiddlewareHandler => {
    return async (c, next) => {
        const auth = c.req.header('authorization');
        if (!auth || !auth.startsWith('Bearer ')) {
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }

        const token = auth.slice('Bearer '.length).trim();
        if (!token) {
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }

        c.set('userBearer', token);
        return next();
    };
};
