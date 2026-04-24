import { cookies } from 'next/headers';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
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
 * `checkRevoked` is enabled outside the emulator so revoked tokens
 * (via `revokeRefreshTokens`) are correctly rejected. Matches core-api's
 * `SessionVerifier.verifyToken` semantics.
 */
function shouldCheckRevoked(): boolean {
  return !isUsingEmulator();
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
 */
export async function getDecodedAuth(req: Request): Promise<DecodedAuth | null> {
  const adminAuth = getAdminAuth();

  // Bearer accepts either a Firebase ID token or a session cookie value
  // (see getAuthenticatedUid for rationale — this path is used by
  // server-proxy-http forwarding during the Phase 4a transport flip).
  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    try {
      return asDecoded(await adminAuth.verifyIdToken(token, shouldCheckRevoked()));
    } catch {
      // Fall through to session-cookie attempt.
    }
    try {
      return asDecoded(
        await adminAuth.verifySessionCookie(token, shouldCheckRevoked()),
      );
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
      return asDecoded(
        await adminAuth.verifySessionCookie(sessionCookie, shouldCheckRevoked()),
      );
    } catch { /* invalid cookie */ }
  }

  return null;
}

export async function getAuthenticatedUid(req: Request): Promise<string | null> {
  const adminAuth = getAdminAuth();

  // 1. Priority: Bearer token. Accepts either a Firebase ID token
  //    (third-party / mobile / API clients) OR a Firebase session cookie
  //    value (server-proxy-http forwarding apps/web's session to core-api
  //    during the Phase 4a transport flip). Try ID-token first — hotter
  //    path — then session-cookie as a fallback. Matches core-api's
  //    SessionVerifier.verifyToken semantics.
  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    let idTokenErrMessage: string | undefined;
    try {
      const decoded = await adminAuth.verifyIdToken(token, shouldCheckRevoked());
      return decoded.uid;
    } catch (err) {
      idTokenErrMessage = (err as Error).message;
      // Fall through to session-cookie.
    }
    try {
      const decoded = await adminAuth.verifySessionCookie(token, shouldCheckRevoked());
      return decoded.uid;
    } catch (err) {
      // Log both errors so support can tell which verification path failed —
      // mirrors core-api's SessionVerifier.verifyToken diagnostic shape.
      console.warn(
        "[AuthHelper] Bearer token failed both ID-token and session-cookie verification:",
        { idTokenErr: idTokenErrMessage, sessionCookieErr: (err as Error).message },
      );
      return null;
    }
  }

  // 2. Fallback: Session Cookie (First-party Web Client).
  // Note: cookies() can throw in some edge cases if not in a request context,
  // though generally safe in Next.js Route Handlers.
  let sessionCookie: string | undefined;
  try {
    const cookieStore = await cookies();
    sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  } catch (err) {
    console.debug("[AuthHelper] Could not access cookies:", (err as Error).message);
  }

  if (sessionCookie) {
    try {
      const decoded = await adminAuth.verifySessionCookie(sessionCookie, shouldCheckRevoked());
      return decoded.uid;
    } catch (err) {
      console.warn("[AuthHelper] Invalid or expired session cookie:", (err as Error).message);
    }
  }

  return null;
}
