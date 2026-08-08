import { cookies } from 'next/headers';
import { sessionVerifier } from './session-verifier';
import { SESSION_COOKIE_NAME } from './constants';

export async function getAuthenticatedUid(req: Request): Promise<string | null> {
    // 1. Bearer token, when it is one we can verify offline.
    //
    //    A failed bearer no longer short-circuits to null — it falls through to
    //    the cookie below. Since identity phase 1 the browser's
    //    `authenticatedApi` attaches an **opaque** `vps_` token, which only the
    //    BFF can resolve (it is a Firestore record, not a signature). apps/web's
    //    few remaining same-origin routes are reached with that header AND the
    //    session cookie, so returning null on the unverifiable half would reject
    //    a request that is perfectly well authenticated by the other.
    const authHeader = req.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        try {
            const decoded = await sessionVerifier.verifyToken(token);
            return decoded.uid;
        } catch (err) {
            console.debug(
                '[AuthHelper] Bearer token not verifiable here, falling back to cookie:',
                (err as Error).message,
            );
        }
    }

    // 2. Fallback: Session Cookie (First-party Web Client).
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
