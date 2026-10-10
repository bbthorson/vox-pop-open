'use server';

import { NextRequest } from 'next/server';
import { withErrorHandler } from '@vox-pop/bff-client/withErrorHandler';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { jsonData } from '@vox-pop/bff-client/route-envelope';
import { REFRESH_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import { clearLoginCookies, revokeServerSession } from '@/lib/auth/server-login';

/**
 * `DELETE /api/v1/auth/session` — sign out.
 *
 * ## Why there is no POST any more
 *
 * The browser holds no credential it could trade for a session: the BFF issues
 * the session JWT directly to the AT Protocol callback. Session creation
 * happens entirely inside that callback, and renewal inside middleware —
 * neither goes through a route the browser can call.
 *
 * Sign-out stays here because it is the one session operation the browser
 * legitimately initiates, and because the cookies are apps/web's to clear
 * (`Set-Cookie` is per-origin — see `specs/auth-architecture.md` §
 * Cross-Origin Topology).
 *
 * Must be DELETE, not GET: a GET logout is CSRF-able from any page that can
 * embed an image pointing at it.
 */
async function deleteHandler(request: NextRequest) {
    const csrfResult = verifyOrigin(request);
    if (csrfResult) return csrfResult;

    // Revoke server-side before clearing, so a "sign out" actually ends the
    // session rather than only forgetting it in this browser. Best-effort by
    // design (`revokeServerSession` swallows failures): a BFF hiccup must not
    // leave the user looking signed in on a device they are trying to leave.
    //
    // This revokes the whole refresh-token FAMILY. Killing just the presented
    // token would leave its already-minted successor live — a sign-out that
    // does not sign anyone out.
    const refreshToken = request.cookies.get(REFRESH_COOKIE_NAME)?.value;
    if (refreshToken) {
        await revokeServerSession(refreshToken);
    }

    // Clears all three credentials, including the readable browser token. The
    // client drops its own copy too, but a client that failed to is exactly the
    // case sign-out has to be robust against.
    return clearLoginCookies(jsonData(null));
}

export const DELETE = withErrorHandler(deleteHandler);
