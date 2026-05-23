import { cookies } from 'next/headers';
import { sessionVerifier } from '@/lib/auth/session-verifier';
import { SESSION_COOKIE_NAME } from '@/lib/constants';

export interface DecodedAuth {
    uid: string;
    /** Active org context from custom claims (null = personal) */
    currentOrg: string | null;
    /** All org memberships from custom claims */
    orgs: Record<string, string>;
    /** Phone number from Firebase Auth (present if user signed in/linked with phone) */
    phone_number?: string;
}

/**
 * Shape the decoded Firebase token — either an ID token or a session
 * cookie — into the shared `DecodedAuth` view used by route handlers.
 * Hoisted to module scope so both Bearer and Cookie paths share it.
 */
function asDecoded(decoded: {
    uid: string;
    currentOrg?: unknown;
    orgs?: unknown;
    phone_number?: unknown;
}): DecodedAuth {
    return {
        uid: decoded.uid,
        currentOrg: (decoded.currentOrg as string) || null,
        orgs: (decoded.orgs as Record<string, string>) || {},
        phone_number: decoded.phone_number as string | undefined,
    };
}

/**
 * Decodes the auth token and returns uid + custom claims.
 * Returns null if not authenticated.
 *
 * PR-F3b stage 3: token verification routes through `sessionVerifier`
 * (jose-based) rather than calling `firebase-admin` directly. The
 * verifier handles ID-token vs session-cookie disambiguation
 * internally — same behavior, no firebase-admin dep.
 */
export async function getDecodedAuth(req: Request): Promise<DecodedAuth | null> {
    // Bearer accepts either a Firebase ID token or a session cookie value
    // (used by server-proxy-http forwarding during the Phase 4a transport
    // flip — apps/web RSC reads its own session cookie and forwards the
    // value as `Authorization: Bearer`).
    const authHeader = req.headers.get('Authorization');
    if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        try {
            return asDecoded(await sessionVerifier.verifyToken(token));
        } catch {
            return null;
        }
    }

    let sessionCookie: string | undefined;
    try {
        const cookieStore = await cookies();
        sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    } catch { /* no cookie access */ }

    if (sessionCookie) {
        try {
            return asDecoded(await sessionVerifier.verifySessionCookie(sessionCookie));
        } catch { /* invalid cookie */ }
    }

    return null;
}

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
