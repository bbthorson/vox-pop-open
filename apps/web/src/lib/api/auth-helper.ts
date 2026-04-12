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
 * Decodes the auth token and returns uid + custom claims.
 * Returns null if not authenticated.
 */
export async function getDecodedAuth(req: Request): Promise<DecodedAuth | null> {
  const adminAuth = getAdminAuth();

  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const idToken = authHeader.split('Bearer ')[1];
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      return {
        uid: decoded.uid,
        currentOrg: (decoded.currentOrg as string) || null,
        orgs: (decoded.orgs as Record<string, string>) || {},
        phone_number: decoded.phone_number,
      };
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
      const decoded = await adminAuth.verifySessionCookie(sessionCookie, !isUsingEmulator());
      return {
        uid: decoded.uid,
        currentOrg: (decoded.currentOrg as string) || null,
        orgs: (decoded.orgs as Record<string, string>) || {},
        phone_number: decoded.phone_number,
      };
    } catch { /* invalid cookie */ }
  }

  return null;
}

export async function getAuthenticatedUid(req: Request): Promise<string | null> {
  const adminAuth = getAdminAuth();

  // 1. Priority: Bearer Token (Third-party / Mobile / API Clients)
  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const idToken = authHeader.split('Bearer ')[1];
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      return decoded.uid;
    } catch (err) {
      console.warn("[AuthHelper] Invalid or expired Bearer token:", (err as Error).message);
      // Fall through to cookie check if needed? No, if Authorization is present and fails, it's an error.
      return null;
    }
  }

  // 2. Fallback: Session Cookie (First-party Web Client)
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
      const decoded = await adminAuth.verifySessionCookie(sessionCookie, !isUsingEmulator());
      return decoded.uid;
    } catch (err) {
      console.warn("[AuthHelper] Invalid or expired session cookie:", (err as Error).message);
    }
  }

  return null;
}
