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
 * **Two** credential flavors reach `requireAuth`, and each is routed by shape
 * rather than tried in sequence, so no request pays a failed verification for
 * a credential class it was never carrying:
 *
 *   1. **Vox Pop session JWT** (`EdDSA`) — apps/web creators, both as the RSC
 *      cookie forwarded by `serverProxy` and, in future, anything else we sign.
 *      Verified in-process against the key ring; no I/O. See `session-jwt.ts`.
 *   2. **Opaque `vps_` token** — apps/public responders, apps/web's browser
 *      code, and apps/mobile. Resolved by server-side record lookup.
 *
 * ## Firebase credentials are no longer accepted at all
 *
 * Two were removed, in two phases, for the same reason: a verifier that accepts
 * a credential nothing issues any more is an attack surface with no user.
 *
 *   - **Session cookies**, in identity phase 2, replaced by flavor 1.
 *   - **ID tokens** (`RS256`), in identity phase 4. Their last consumer was
 *     apps/mobile, which now carries flavor 2 like everything else. (The
 *     docblock this replaces also named apps/embed — wrongly: embed ships no
 *     Firebase SDK, never authenticates in the iframe, and uploads anonymously.
 *     A flavor believed to have two constituents had one, which is how a path
 *     with no owner survives review.)
 *
 * Removing them retired a Google round trip on the hot path — `verifyIdToken`
 * ran with `checkRevoked`, which fetches the user record from the Firebase Auth
 * backend on *every* authenticated request — and the
 * `iam.serviceAccounts.signBlob` grant behind the custom token that minted them.
 * Firebase Auth remains the user *directory* (uids are Auth uids); it is no
 * longer an issuer of anything this service accepts.
 */
export interface VerifiedSession {
    uid: string;
    [claim: string]: unknown;
}

interface SessionVerifier {
    verifyToken(token: string): Promise<VerifiedSession>;
}

/** Thrown when the presented credential matches no accepted token flavor. */
class UnverifiedTokenError extends Error {
    constructor() {
        super('Token is not a valid session JWT or session token');
        this.name = 'UnverifiedTokenError';
    }
}

const voxPopSessionVerifier: SessionVerifier = {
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

        // Our own session JWT — routed on the `EdDSA` header. The header is
        // unverified at this point and that is fine: it only picks which
        // verifier runs, and that verifier checks the signature, issuer,
        // audience and algorithm itself.
        if (looksLikeSessionJwt(token)) {
            try {
                return await verifySessionJwt(token);
            } catch (err) {
                logger.info({ err }, '[auth] session JWT failed verification');
                throw new UnverifiedTokenError();
            }
        }

        // Anything else — including a Firebase ID token from a build that
        // predates identity phase 4 — is rejected outright rather than tried
        // against a third verifier. There is no fallback by design: see the
        // module note.
        logger.info('[auth] credential matched no accepted token flavor');
        throw new UnverifiedTokenError();
    },
};

/** Active SessionVerifier. Swappable for tests via module mock. */
export const sessionVerifier: SessionVerifier = voxPopSessionVerifier;
