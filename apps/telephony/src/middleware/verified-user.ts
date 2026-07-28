import type { MiddlewareHandler } from 'hono';
import { resolveViewerUid } from '../lib/forwarding.js';
import { ApiClientError } from '../lib/api-client.js';
import { errorEnvelope } from '../lib/error-envelope.js';

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * The uid behind `userBearer`, as resolved by the BFF. Only set by
         * `requireVerifiedUser()` — a route that merely ran `requireUserBearer()`
         * has NOT had its caller authenticated.
         */
        viewerUid: string;
    }
}

/**
 * Turn the *presence* check of `requireUserBearer()` into an actual
 * authentication check, by asking the BFF who the bearer belongs to.
 *
 * Telephony cannot verify a Firebase token itself — no firebase-admin, banned by
 * eslint.config.mjs — which is why `requireUserBearer` documents itself as a
 * presence check only. That is safe for routes that go on to *use* the bearer
 * against the BFF, because the BFF rejects a bad one and the route fails with
 * it. It is NOT safe for a route that never calls the BFF: there, nothing
 * downstream ever looks at the token, and `Authorization: Bearer anything` is
 * as good as a real session. `/users/me/phone-lookup` was exactly that — an
 * open, per-call-billed Twilio Lookup proxy on the public internet.
 *
 * Use this on any route that (a) never forwards the bearer to the BFF, or
 * (b) needs a uid it can trust for a system-auth write.
 *
 * Costs one round-trip to `GET /api/v1/users/me`. Mount it AFTER
 * `requireUserBearer()`, which supplies `userBearer`.
 */
export const requireVerifiedUser = (): MiddlewareHandler => {
    return async (c, next) => {
        const bearer = c.get('userBearer') as string | undefined;
        if (!bearer) {
            // Programmer error: requireUserBearer() didn't run first.
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }

        let uid: string | null;
        try {
            uid = await resolveViewerUid(bearer);
        } catch (err) {
            if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
                return c.json(errorEnvelope(c, 'Authentication required'), 401);
            }
            throw err;
        }

        if (!uid) {
            // Valid token, no profile yet — signed in but not onboarded.
            return c.json(errorEnvelope(c, 'Finish setting up your account first'), 403);
        }

        c.set('viewerUid', uid);
        return next();
    };
};
