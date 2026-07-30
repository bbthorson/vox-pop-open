import { cookies } from 'next/headers';
import { sessionVerifier } from './session-verifier';
import { SESSION_COOKIE_NAME } from './constants';

export async function getAuthenticatedUid(req: Request): Promise<string | null> {
    // 1. Priority: Bearer token. The unified `verifyToken` tries ID-token
    //    first (hotter path: mobile + embed + browser), then session-cookie
    //    (server-proxy-http forwarding). Mirrors core-api's
    //    SessionVerifier.verifyToken semantics.
    const authHeader = req.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        try {
            const decoded = await sessionVerifier.verifyToken(token);
            return decoded.uid;
        } catch (err) {
            console.warn(
                '[AuthHelper] Bearer token failed verification:',
                (err as Error).message,
            );
            return null;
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
