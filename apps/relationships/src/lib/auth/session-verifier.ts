import { getAdminAuth, isUsingEmulator } from '../firebase-admin.js';
import { logger } from '../logger.js';

/**
 * Authenticated session. Shape-compatible with Firebase's `DecodedIdToken`:
 * `uid` always present, custom claims as extra properties. Verbatim mirror of
 * `apps/core-api/src/lib/auth/session-verifier.ts` — relationships accepts the same
 * two token flavors (ID token OR session cookie) and tries both in sequence.
 */
export interface VerifiedSession {
    uid: string;
    [claim: string]: unknown;
}

export interface SessionVerifier {
    verifyToken(token: string): Promise<VerifiedSession>;
}

const firebaseSessionVerifier: SessionVerifier = {
    async verifyToken(token: string): Promise<VerifiedSession> {
        const checkRevoked = !isUsingEmulator();
        const auth = getAdminAuth();

        // Try ID token first (hotter path: browser authenticatedApi, mobile).
        try {
            const decoded = await auth.verifyIdToken(token, checkRevoked);
            return decoded as VerifiedSession;
        } catch (idTokenErr) {
            // Fall back to session cookie (apps/web RSC path).
            try {
                const decoded = await auth.verifySessionCookie(token, checkRevoked);
                return decoded as VerifiedSession;
            } catch (sessionCookieErr) {
                const altErr = idTokenErr as { message?: string; code?: string } | null;
                logger.warn(
                    {
                        err: sessionCookieErr,
                        idTokenErrMessage: altErr?.message,
                        idTokenErrCode: altErr?.code,
                    },
                    '[auth] token failed both ID-token and session-cookie verification',
                );
                throw sessionCookieErr;
            }
        }
    },
};

/** Active SessionVerifier. Swappable for tests via module mock. */
export const sessionVerifier: SessionVerifier = firebaseSessionVerifier;
