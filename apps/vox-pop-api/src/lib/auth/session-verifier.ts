import { getAdminAuth, isUsingEmulator } from '../firebase-admin.js';
import { logger } from '../logger.js';
import {
    isOtpSessionToken,
    resolveOtpSession,
} from '../../adapters/outbound/firebase/otp-sessions.js';
import { looksLikeSessionJwt, verifySessionJwt } from './session-jwt.js';

/**
 * Authenticated session. Shape-compatible with Firebase's `DecodedIdToken`:
 * `uid` always present, custom claims as extra properties.
 *
 * Three credential flavors reach `requireAuth`, and each is routed by shape
 * rather than tried in sequence, so no request pays a failed verification for
 * a credential class it was never carrying:
 *
 *   1. **Vox Pop session JWT** (`EdDSA`) — apps/web creators, both as the RSC
 *      cookie forwarded by `serverProxy` and, in future, anything else we sign.
 *      Verified in-process against the key ring; no I/O. See `session-jwt.ts`.
 *   2. **Opaque `vps_` token** — apps/public responders and apps/web's browser
 *      code. Resolved by server-side record lookup.
 *   3. **Firebase ID token** (`RS256`) — apps/mobile and apps/embed, which
 *      still run the Firebase client SDK.
 *
 * Firebase **session cookies** are no longer accepted. Identity phase 2
 * replaced them with flavor 1; the fallback that used to verify them is gone
 * rather than dormant, because a verifier that accepts a credential nothing
 * issues anymore is an attack surface with no user.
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
        super('Token is not a valid session JWT, browser session, or Firebase ID token');
        this.name = 'UnverifiedTokenError';
    }
}

const firebaseSessionVerifier: SessionVerifier = {
    async verifyToken(token: string): Promise<VerifiedSession> {
        // Opaque BFF-issued session (apps/public responders, apps/web browser
        // code). Checked first and by prefix, so it is resolved by a
        // server-side record lookup rather than by trusting anything inside the
        // token.
        //
        // This replaces a fallback that base64-decoded a JWT payload and
        // returned whatever `uid`/`sub` it found WITHOUT verifying the
        // signature. Any unsigned three-segment string carrying
        // `{"uid":"<victim>"}` authenticated as that user against every
        // `requireAuth` route in the BFF. Nothing here parses the token.
        if (isOtpSessionToken(token)) {
            const session = await resolveOtpSession(token);
            if (session) return { uid: session.uid };
            logger.info('[auth] browser session token unknown or expired');
            throw new UnverifiedTokenError();
        }

        // Our own session JWT — routed on the `EdDSA` header, which no Firebase
        // token carries. The header is unverified at this point and that is
        // fine: it only picks which verifier runs, and that verifier checks the
        // signature, issuer, audience and algorithm itself.
        if (looksLikeSessionJwt(token)) {
            try {
                return await verifySessionJwt(token);
            } catch (err) {
                logger.info({ err }, '[auth] session JWT failed verification');
                throw new UnverifiedTokenError();
            }
        }

        // Firebase ID token — apps/mobile and apps/embed still mint these via
        // the client SDK. No session-cookie fallback: nothing issues them since
        // identity phase 2.
        try {
            const decoded = await getAdminAuth().verifyIdToken(token, !isUsingEmulator());
            return decoded as VerifiedSession;
        } catch (err) {
            logger.warn({ err }, '[auth] Firebase ID token failed verification');
            throw err;
        }
    },
};

/** Active SessionVerifier. Swappable for tests via module mock. */
export const sessionVerifier: SessionVerifier = firebaseSessionVerifier;
