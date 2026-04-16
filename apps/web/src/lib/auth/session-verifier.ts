import 'server-only';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';

/**
 * Represents an authenticated session on the server, in a form portable across
 * identity providers.
 *
 * Shape is intentionally compatible with Firebase's `DecodedIdToken`: `uid` is
 * always present, and custom claims (e.g. `currentOrg`) are accessed as
 * properties on the session object. A non-Firebase `SessionVerifier` (generic
 * OIDC, self-hosted auth) can produce the same shape from its claims.
 */
export interface VerifiedSession {
  uid: string;
  [claim: string]: unknown;
}

/**
 * SessionVerifier is the portable interface between server code and whatever
 * identity provider is in use. The default implementation is backed by
 * Firebase Admin; alternative implementations (generic OIDC, self-hosted auth)
 * can be plugged in when Phase 2 of the decoupling migration lands.
 *
 * Server Components MUST call through this interface (via `verifySessionCookie`
 * below) rather than importing `firebase-admin` directly. See
 * `specs/decoupling-migration.md`.
 */
export interface SessionVerifier {
  verifySessionCookie(cookie: string): Promise<VerifiedSession>;
}

const firebaseSessionVerifier: SessionVerifier = {
  async verifySessionCookie(cookie: string): Promise<VerifiedSession> {
    // The second arg to Firebase's `verifySessionCookie` is `checkRevoked`;
    // it's disabled against the Auth emulator because the emulator doesn't
    // fully support revocation checks and would otherwise reject every cookie.
    const decoded = await getAdminAuth().verifySessionCookie(cookie, !isUsingEmulator());
    return decoded as VerifiedSession;
  },
};

/**
 * Active SessionVerifier. Swappable for tests; replaceable in Phase 2 when
 * core/hosted extraction happens.
 */
export const sessionVerifier: SessionVerifier = firebaseSessionVerifier;

/**
 * Convenience function — the single entry point Server Components should use
 * for session verification. Throws on invalid/expired/tampered sessions; the
 * caller is responsible for catching and redirecting.
 */
export async function verifySessionCookie(cookie: string): Promise<VerifiedSession> {
  return sessionVerifier.verifySessionCookie(cookie);
}
