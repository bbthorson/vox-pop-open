/**
 * Constants for the Vox Pop **session JWT** — the signed credential the BFF
 * issues and apps/web verifies offline on every gated RSC render.
 *
 * ## Why this file exists
 *
 * Identity phase 2 replaced the Firebase session cookie with a JWT we sign
 * ourselves. Two independently-deployed services now have to agree on the
 * `iss`, `aud`, and `alg` of that token, and a mismatch is not a compile
 * error — it is a total login outage that only shows up at runtime, as every
 * `jwtVerify` in apps/web throwing `ERR_JWT_CLAIM_VALIDATION_FAILED`. Declaring
 * them once, in the package both tiers already depend on, is what makes the
 * agreement checkable rather than aspirational.
 *
 * Nothing here is secret. The private key lives in Secret Manager and never
 * leaves the BFF; the public half is published at {@link SESSION_JWKS_PATH}.
 */

/**
 * `iss` claim on every session JWT, and the value apps/web requires.
 *
 * A URI by JWT convention, but it is an **identifier, not an endpoint** — it is
 * never fetched, and it deliberately does not track the BFF's actual hostname
 * (which has changed twice: App Hosting → Cloud Run → api.voxpop.audio). Tying
 * the issuer to a deploy target would invalidate every live session on the next
 * DNS move.
 */
export const SESSION_JWT_ISSUER = 'https://voxpop.audio';

/**
 * `aud` claim. Names the credential's intended consumer, so a token minted for
 * one surface can't be replayed at another if we later issue JWTs to mobile or
 * to third-party API clients with different privileges.
 */
export const SESSION_JWT_AUDIENCE = 'vox-pop-web';

/**
 * Ed25519. Chosen over RS256 for small keys and fast verification — this runs
 * on every gated page render — and because `jose` resolves it through the same
 * `createRemoteJWKSet` path as any other alg, so nothing downstream is special.
 *
 * Pinned as an allow-list at every verification site. Accepting whatever the
 * token's own header asks for is the classic JWT algorithm-confusion bug.
 */
export const SESSION_JWT_ALG = 'EdDSA';

/**
 * Where the BFF publishes the public half of its signing key(s).
 *
 * Standard well-known path so the endpoint is guessable and tool-compatible,
 * even though the only consumer today is apps/web's `createRemoteJWKSet`.
 */
export const SESSION_JWKS_PATH = '/.well-known/jwks.json';

/**
 * Session-JWT lifetime: 15 minutes.
 *
 * The token is verified offline against a cached public key, so nothing checks
 * a revocation list on the hot path — which means the TTL *is* the revocation
 * window. Fifteen minutes bounds the damage from a leaked cookie while keeping
 * refreshes rare enough (once per 15 min of active use) that the round trip in
 * middleware is invisible.
 */
export const SESSION_JWT_TTL_SECONDS = 15 * 60;

/**
 * Refresh-token lifetime: 5 days, matching what the Firebase session cookie
 * used to give (`SESSION_DURATION_SECONDS`), so phase 2 changes the mechanism
 * without changing how often a creator has to sign in with Bluesky.
 *
 * Sliding: each rotation issues a fresh 5-day token, so continuous use never
 * expires. The 5 days is therefore a *5-days-idle* limit.
 */
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 5;

/**
 * Prefix on every refresh token.
 *
 * Same role the `vps_` prefix plays for opaque browser sessions: it makes the
 * credential identifiable in a log or a bug report, and it lets a verifier
 * reject an obviously-wrong credential class without a database round trip.
 * Distinct from `vps_` on purpose — a refresh token is NOT an access
 * credential, and must never authenticate an API call.
 */
export const REFRESH_TOKEN_PREFIX = 'vpr_';

/**
 * How long a just-rotated refresh token keeps working: 30 seconds.
 *
 * Rotation with reuse detection normally treats a second use of a spent token
 * as theft and kills the whole family. But two honest requests can race — a
 * browser prefetch alongside the navigation that triggered it, or a user
 * double-clicking a link — and punishing that logs the real user out for no
 * reason. Within the grace window a spent token instead mints a fresh sibling
 * in the same family; past it, the family dies.
 *
 * The window is short because it is exactly the period in which a stolen token
 * is still usable: long enough to absorb a request race, far too short to be a
 * practical attack surface.
 */
export const REFRESH_GRACE_WINDOW_SECONDS = 30;
