import { cookies } from 'next/headers';
import { sessionVerifier } from './session-verifier';
import { SESSION_COOKIE_NAME } from './constants';

/**
 * Resolve the caller of an apps/web same-origin route to a uid, or null.
 *
 * ## A presented Bearer is conclusive
 *
 * If the request carries an `Authorization` header, its verdict stands — a
 * failed one returns null rather than falling through to the cookie.
 *
 * It did fall through, and had to: from identity phase 1 until
 * credential-collapse phase 4 the browser's `authenticatedApi` attached an
 * **opaque** `vps_` token, which only the BFF could resolve (a Firestore record,
 * not a signature). Same-origin routes were reached with that header *and* the
 * session cookie, so rejecting on the unverifiable half would have rejected a
 * request the other half authenticated perfectly well.
 *
 * That is gone: the browser now attaches the session JWT, which this verifier
 * checks offline. And the fall-through was never free — it meant a request that
 * explicitly presented a bad credential could still be authenticated by ambient
 * cookie authority, which is precisely the property you do not want from a
 * header a caller chose to send.
 *
 * The cookie remains the answer for a caller that sends **no** header at all.
 * That is not a fallback but the other of two ordinary sources, and it is what a
 * form post or a document-initiated request would use.
 */
export async function getAuthenticatedUid(req: Request): Promise<string | null> {
    const authHeader = req.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        try {
            const decoded = await sessionVerifier.verifyToken(token);
            return decoded.uid;
        } catch (err) {
            console.debug('[AuthHelper] Bearer token rejected:', (err as Error).message);
            return null;
        }
    }

    // No header presented — read the session cookie.
    // Note: cookies() can throw in some edge cases if not in a request
    // context, though generally safe in Next.js Route Handlers.
    let sessionCookie: string | undefined;
    try {
        const cookieStore = await cookies();
        sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    } catch (err) {
        console.debug("[AuthHelper] Could not access cookies:", (err as Error).message);
    }

    if (sessionCookie) {
        try {
            const decoded = await sessionVerifier.verifySessionCookie(sessionCookie);
            return decoded.uid;
        } catch (err) {
            console.warn("[AuthHelper] Invalid or expired session cookie:", (err as Error).message);
        }
    }

    return null;
}
