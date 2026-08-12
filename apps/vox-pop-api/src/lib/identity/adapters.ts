import {
    createRefreshToken,
    isRefreshToken,
    revokeRefreshTokenFamily,
    rotateRefreshToken,
} from '../../adapters/outbound/firebase/refresh-tokens.js';
import { looksLikeSessionJwt, mintSessionJwt, verifySessionJwt } from '../auth/session-jwt.js';
import type {
    AccessTokenIssuer,
    AccessTokenVerifier,
    RefreshTokenStore,
} from './ports.js';

/**
 * The bindings in use — one per role from `ports.ts`.
 *
 * Thin on purpose. The implementations already existed and are good; what was
 * missing was a place where the choice of implementation is *stated* rather
 * than implied by whichever module happened to import which. This file is that
 * place, and it is the file you edit to change a backend.
 *
 * ## What each is bound to today
 *
 * | Role | Binding | Swappable? |
 * | :-- | :-- | :-- |
 * | Generate | Ed25519 JWT, key ring in-process | yes — anything that signs |
 * | Check | same key ring, offline | should stay put; runs per request |
 * | Store | Firestore `web_refresh_tokens` | **yes, and most likely to move** |
 *
 * The signer and the checker share a binding because they share a key ring, not
 * because the roles are the same. If signing ever moves to an isolated service,
 * this is where the two names stop pointing at one object — and nothing that
 * consumes them has to change, which is the entire reason they are two names.
 */

/** Ed25519 session JWTs. Lifetime comes from `SESSION_POLICY`, never the caller. */
export const accessTokenIssuer: AccessTokenIssuer = {
    issue: (uid, audience, claims) => mintSessionJwt(uid, claims ?? {}, audience),
};

/** The same key ring, verifying. Offline — no I/O, no revocation list. */
export const accessTokenVerifier: AccessTokenVerifier = {
    verify: verifySessionJwt,
    looksLikeMine: looksLikeSessionJwt,
};

/**
 * Firestore-backed refresh tokens.
 *
 * The binding most likely to change: nothing about a rotating opaque token
 * wants a document database in particular, and a self-hosting carrier
 * deployment may have no Firebase at all. The three guarantees in
 * `RefreshTokenStore`'s docblock are what a replacement has to reproduce —
 * digest-only storage, atomic rotation, and an audience it carries rather than
 * accepts.
 */
export const refreshTokenStore: RefreshTokenStore = {
    create: createRefreshToken,
    rotate: rotateRefreshToken,
    revokeFamily: revokeRefreshTokenFamily,
    owns: isRefreshToken,
};
