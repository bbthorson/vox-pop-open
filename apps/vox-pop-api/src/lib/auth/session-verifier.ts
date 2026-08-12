import { logger } from '../logger.js';
import { looksLikeSessionJwt, verifySessionJwt } from './session-jwt.js';

/**
 * Authenticated session. Shape-compatible with Firebase's `DecodedIdToken`:
 * `uid` always present, custom claims as extra properties.
 *
 * **One** credential reaches `requireAuth`: the Vox Pop session JWT (`EdDSA`),
 * signed by this service and verified in-process against the key ring, with no
 * I/O at all. Every client presents it — apps/web creators (as the RSC cookie
 * `serverProxy` forwards, and as the browser's Bearer), apps/public responders,
 * apps/mobile. See `session-jwt.ts`.
 *
 * ## Four credential classes have been removed from this file
 *
 * All four for the same reason, worth stating once because it is the argument
 * for the next removal too: **a verifier that accepts a credential nothing
 * issues any more is an attack surface with no user.** It cannot be exercised by
 * a legitimate client, so nothing will notice if it breaks, and nothing will
 * notice if it is subverted.
 *
 *   - **Firebase session cookies**, in identity phase 2.
 *   - **Firebase ID tokens** (`RS256`), in identity phase 4. That removal
 *     retired a Google round trip on the hot path — `verifyIdToken` ran with
 *     `checkRevoked`, which reads the user record from the Firebase Auth backend
 *     on *every* authenticated request — and the
 *     `iam.serviceAccounts.signBlob` grant behind the custom tokens that minted
 *     them.
 *   - **An unsigned-JWT fallback** that base64-decoded a payload and returned
 *     whatever `uid` it found. Any three-segment string carrying
 *     `{"uid":"<victim>"}` authenticated as that user against every `requireAuth`
 *     route. Replaced by the opaque token below, then removed with it.
 *   - **The opaque `vps_` token**, in credential-collapse phase 4. It cost a
 *     Firestore point read per authenticated request, and — the reason it had to
 *     go rather than merely be deprecated — it carried **no privilege tier**, so
 *     a holder could not be placed in one. It was handed to creators, to mobile,
 *     and to responders alike from a record that distinguished none of them.
 *
 * What that last removal buys, beyond the read: `VerifiedSession.audience` is
 * now total. Every credential this function returns names the tier it was issued
 * for, so a route may gate on tier without a null case that would have to fail
 * closed. See `ports.ts`.
 *
 * Firebase Auth remains the user *directory* (uids are Auth uids); it is not an
 * issuer of anything this service accepts.
 */
export type { VerifiedSession } from '../identity/ports.js';
import type { VerifiedSession } from '../identity/ports.js';

interface SessionVerifier {
    verifyToken(token: string): Promise<VerifiedSession>;
}

/** Thrown when the presented credential is not a valid session JWT. */
class UnverifiedTokenError extends Error {
    constructor() {
        super('Token is not a valid session JWT');
        this.name = 'UnverifiedTokenError';
    }
}

const voxPopSessionVerifier: SessionVerifier = {
    async verifyToken(token: string): Promise<VerifiedSession> {
        // Routed on the `EdDSA` header before verifying. The header is
        // unverified at this point and that is fine: with one flavor left the
        // check only decides whether to bother, and `verifySessionJwt` checks
        // the signature, issuer, audience and algorithm itself.
        //
        // Nothing in this function parses a token for identity. That is not a
        // stylistic preference — it is the shape of the bug this file used to
        // have (see the module note).
        if (!looksLikeSessionJwt(token)) {
            // Anything else — an opaque `vps_` from before phase 4, a Firebase
            // ID token from before identity phase 4 — is rejected outright
            // rather than tried against a second verifier. There is no fallback
            // by design.
            logger.info('[auth] credential is not a session JWT');
            throw new UnverifiedTokenError();
        }

        try {
            return await verifySessionJwt(token);
        } catch (err) {
            logger.info({ err }, '[auth] session JWT failed verification');
            throw new UnverifiedTokenError();
        }
    },
};

/** Active SessionVerifier. Swappable for tests via module mock. */
export const sessionVerifier: SessionVerifier = voxPopSessionVerifier;
