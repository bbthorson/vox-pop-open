import type { SessionAudience, SessionClient } from '@vox-pop/shared';

/**
 * The identity boundary: **three roles, not one service.**
 *
 * Something has to *generate* a credential, something has to *check* one, and
 * something has to *store* the long-lived half. Those are three jobs. Today one
 * process does all three and one vendor (Firebase) backs the storage — and that
 * is the right answer for now. But "one process does all three" is a deployment
 * fact, and it kept leaking into the code as an assumption: issuance reached
 * straight into a Firestore module, verification imported the signer, and the
 * only way to answer "could storage be something else?" was to read every call
 * site and find out.
 *
 * These interfaces are the seam. Each role names what it needs and nothing
 * else, so the three can stay collapsed, split into three deployables, or land
 * on three different backends, without the code that *uses* them changing.
 *
 * ## What this is not
 *
 * Not an argument for `apps/auth`. `specs/auth-credential-collapse.md` § 6
 * rejects a separate auth *deployable* — the BFF verifies every request, so it
 * must keep the verifier regardless, and moving issuance out would leave issuer
 * and verifier in separate services sharing a signing key with a network hop
 * added to login. That reasoning is untouched. This is internal segmentation:
 * the roles are separable *in the code* whether or not they are ever separated
 * in deployment, which is what makes the question answerable later instead of
 * archaeological.
 *
 * ## Where the seams actually pay
 *
 * - **Store** is the near-term one. Refresh tokens live in Firestore because
 *   the BFF already has it. Nothing about a rotating opaque token wants a
 *   document database in particular; Redis or Postgres would serve it as well
 *   or better, and a self-hosting carrier deployment
 *   (`specs/future/telecom-identity.md`) may have no Firebase at all.
 * - **Generate** would move if signing ever belongs in an isolated blast radius
 *   — the compliance trigger § 6 names.
 * - **Check** is the one that should stay put. It runs on every request.
 */

// =============================================================================
// Generate
// =============================================================================

export interface MintedAccessToken {
    token: string;
    /** Absolute expiry — for cookie `maxAge`, wire responses, and logging. */
    expiresAt: Date;
}

/** Claims carried beyond the registered ones. Kept deliberately small. */
export interface AccessTokenClaims {
    /** Active organization, when the user has one. */
    currentOrg?: string | null;
    /**
     * The verified AT Protocol DID, when the door was the OAuth ceremony.
     *
     * A *human* identity rather than a join key — see the same field on
     * `SessionJwtClaims` for why the two are not interchangeable, and why
     * `requireAdmin()` gates on this one.
     */
    did?: string;
}

/**
 * Generates access tokens.
 *
 * The audience is an argument, not a lookup: the *door* knows which tier it
 * authenticated and nothing downstream can recover that. Implementations read
 * `SESSION_POLICY` for the lifetime rather than taking a TTL, so a caller
 * cannot ask for a longer-lived token than its tier allows.
 */
export interface AccessTokenIssuer {
    issue(
        uid: string,
        audience: SessionAudience,
        claims?: AccessTokenClaims,
    ): Promise<MintedAccessToken>;
}

// =============================================================================
// Check
// =============================================================================

/**
 * A verified session. Shape-compatible with Firebase's `DecodedIdToken`: `uid`
 * always present, everything else as claims.
 */
export interface VerifiedSession {
    uid: string;
    /**
     * The tier the credential was issued for. Never inferred — always read from
     * the verified credential.
     *
     * **Total, as of credential-collapse phase 4.** It was `SessionAudience |
     * null` for exactly as long as the opaque `vps_` token existed: that
     * credential was handed to creators, to apps/mobile, and to responders from
     * a record that distinguished none of them, so there was no honest tier to
     * report for a holder of one. Deleting it did not merely remove a branch —
     * it made the question answerable for every credential in the system.
     *
     * What that buys: a route may gate on tier without a null case. While the
     * null existed, every such gate had to decide what to do with "no tier", and
     * the only safe answer was to reject — meaning a tier gate could never be
     * added to a route apps/public reached, because the same token served both.
     */
    audience: SessionAudience;
    [claim: string]: unknown;
}

/**
 * Checks access tokens.
 *
 * Deliberately separate from {@link AccessTokenIssuer} even though one class
 * implements both today. They have different scaling profiles (verification
 * runs per request, issuance per login), different failure consequences, and
 * — with asymmetric keys — different secrets: the checker needs only the public
 * half. Naming them apart is what makes that visible.
 */
export interface AccessTokenVerifier {
    /** Throws on anything invalid. The caller decides what that means. */
    verify(token: string): Promise<VerifiedSession>;
    /**
     * Cheap shape test for routing a credential to the right verifier without
     * paying failed attempts first. Reads unverified bytes, which is safe: the
     * only thing riding on the answer is which verifier runs next, and that one
     * checks the signature itself.
     */
    looksLikeMine(token: string): boolean;
}

// =============================================================================
// Store
// =============================================================================

export interface IssuedRefreshToken {
    token: string;
    expiresAt: Date;
    familyId: string;
    /** The tier this family mints access tokens for. Fixed at login. */
    audience: SessionAudience;
}

export type RotateResult =
    | { ok: true; uid: string; audience: SessionAudience; next: IssuedRefreshToken }
    /**
     * `unknown` — never issued, or already swept. `expired` — past its TTL.
     * `reused` — presented after being spent, outside the grace window; the
     * family has been revoked. All three mean "send the user to /login", kept
     * distinct because only `reused` is a security event worth alerting on.
     */
    | { ok: false; reason: 'unknown' | 'expired' | 'reused' };

/**
 * Stores the long-lived half.
 *
 * The only role that is inherently stateful, and therefore the only one whose
 * backend is a real choice. An implementation owes three guarantees, all of
 * which are properties of the *contract* rather than of Firestore:
 *
 *   1. **The token is never stored in the clear.** Persist a digest; a database
 *      export or a console screenshot must leak nothing usable.
 *   2. **Rotation is atomic.** Two concurrent redemptions must not both
 *      succeed — that would leave two live successors in one family and defeat
 *      reuse detection entirely.
 *   3. **The audience and lifetime are carried, never re-supplied.** A successor
 *      inherits its family's tier and its TTL. A client that could name its own
 *      audience on rotation could rotate its way up a privilege tier; one that
 *      could name its own TTL could rotate its way to an immortal session.
 */
export interface RefreshTokenStore {
    /**
     * Start a family — a login. There is deliberately no way to *join* an
     * existing family from here: continuing one is `rotate`'s job, inside its
     * transaction, which is what makes guarantee 2 enforceable.
     *
     * `client` sets how long the family survives idle (see
     * `refreshTtlSecondsFor`). It is a property of the device, not of the
     * privilege tier — a phone cannot be told to sign in again as cheaply as a
     * browser can.
     */
    create(
        uid: string,
        audience: SessionAudience,
        client?: SessionClient,
    ): Promise<IssuedRefreshToken>;
    /** Spend a token, return its successor. See guarantee 2. */
    rotate(token: string): Promise<RotateResult>;
    /** Sign-out, or reuse detection: kill the whole family the token belongs to. */
    revokeFamily(token: string): Promise<void>;
    /** True when `token` has this store's shape. Cheap; no I/O. */
    owns(token: string): boolean;
}
