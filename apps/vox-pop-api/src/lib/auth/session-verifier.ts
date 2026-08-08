import { getAdminAuth, isUsingEmulator } from '../firebase-admin.js';
import { logger } from '../logger.js';
import {
    isOtpSessionToken,
    resolveOtpSession,
} from '../../adapters/outbound/firebase/otp-sessions.js';

/**
 * Authenticated session. Shape-compatible with Firebase's `DecodedIdToken`:
 * `uid` always present, custom claims as extra properties. Verbatim mirror of
 * `apps/core-api/src/lib/auth/session-verifier.ts` — the BFF accepts the same
 * two token flavors (ID token OR session cookie) and tries both in sequence,
 * plus a third the BFF issues itself: the opaque phone-OTP session token that
 * apps/public responders carry (`adapters/outbound/firebase/otp-sessions.ts`).
 */
export interface VerifiedSession {
    uid: string;
    [claim: string]: unknown;
}

interface SessionVerifier {
    verifyToken(token: string): Promise<VerifiedSession>;
}

/** Thrown when every accepted token flavor rejects the presented credential. */
class UnverifiedTokenError extends Error {
    constructor() {
        super('Token is not a valid ID token, session cookie, or OTP session');
        this.name = 'UnverifiedTokenError';
    }
}

const firebaseSessionVerifier: SessionVerifier = {
    async verifyToken(token: string): Promise<VerifiedSession> {
        // Opaque BFF-issued OTP session (apps/public responders). Checked first
        // and by prefix, so it never pays two failed Firebase verifications —
        // and, more importantly, so it is resolved by a server-side record
        // lookup rather than by trusting anything inside the token.
        //
        // This replaces a fallback that base64-decoded a JWT payload and
        // returned whatever `uid`/`sub` it found WITHOUT verifying the
        // signature. Any unsigned three-segment string carrying
        // `{"uid":"<victim>"}` authenticated as that user against every
        // `requireAuth` route in the BFF. Nothing here parses the token.
        if (isOtpSessionToken(token)) {
            const session = await resolveOtpSession(token);
            if (session) return { uid: session.uid };
            logger.info('[auth] OTP session token unknown or expired');
            throw new UnverifiedTokenError();
        }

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
