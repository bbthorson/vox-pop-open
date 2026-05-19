import type { MiddlewareHandler } from 'hono';

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * Raw user bearer token (without the "Bearer " prefix), stashed
         * by `requireUserBearer()` for downstream forwarding to core-api.
         * Telephony never verifies this token — core-api does. Treat it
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
 * core-api's responsibility (telephony has no firebase-admin import).
 *
 * Architectural assumption: telephony is reached either (a) directly by
 * a trusted ingress with a pre-validated user identity attached, or
 * (b) via apps/web's `protectedRoute` proxy, which already verified
 * the session cookie and extracted the Firebase ID token before
 * forwarding. The bearer is a pass-through credential — telephony
 * uses it when calling core-api so the canonical write executes with
 * the right user identity. Forging the header bypasses no security:
 * any data write still has to satisfy core-api's verification.
 *
 * For routes that must NOT be callable without an authenticated user
 * (call-forwarding setup, phone-lookup) this middleware is the
 * presence check. The actual write authorization is enforced by
 * core-api after the request lands.
 */
export const requireUserBearer = (): MiddlewareHandler => {
    return async (c, next) => {
        const auth = c.req.header('authorization');
        if (!auth || !auth.startsWith('Bearer ')) {
            return c.json(
                {
                    status: 'error',
                    message: 'Authentication required',
                    requestId: c.get('requestId'),
                },
                401,
            );
        }

        const token = auth.slice('Bearer '.length).trim();
        if (!token) {
            return c.json(
                {
                    status: 'error',
                    message: 'Authentication required',
                    requestId: c.get('requestId'),
                },
                401,
            );
        }

        c.set('userBearer', token);
        return next();
    };
};
