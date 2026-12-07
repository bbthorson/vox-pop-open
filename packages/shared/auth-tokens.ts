/**
 * Constants for the Vox Pop **session JWT** — the signed credential the BFF
 * issues and apps/web verifies offline on every gated RSC render.
 *
 * ## Why this file exists
 *
 * The session credential is a JWT we sign ourselves (identity phase 2). Two independently-deployed services now have to agree on the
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
 *
 * @deprecated Prefer {@link SESSION_AUDIENCES}. Kept as an alias of the creator
 * audience so no existing import has to move in the same change that introduces
 * the second one.
 */
export const SESSION_JWT_AUDIENCE = 'vox-pop-web';

/**
 * The audiences a session JWT can be minted for — credential collapse § 3.1.
 *
 * Two *tiers of access*, not two clients. What separates them is what a holder
 * may do and how long they may do it for, so a surface's audience follows its
 * privilege, never its runtime:
 *
 *   - **creator** — full account access: apps/web's dashboard, and apps/mobile,
 *     which is a first-party client of the same account. Short TTL.
 *   - **responder** — apps/public, where a phone-verified visitor answers a
 *     prompt. It can read its own profile and post replies; it can never reach a
 *     creator's inbox.
 *   - **api** — a creator's own scripts, holding a token exchanged for a
 *     personal API key (`POST /api/v1/auth/token`). Accepted only by routes
 *     that opt in, which today means the bulk export and nothing else, so a
 *     leaked key can read audio and cannot post, edit or reach settings.
 *
 * ## The literal values are a wire contract — do not edit them
 *
 * `'vox-pop-web'` is not a typo left over from a rename. It is the `aud` on
 * every session JWT already in circulation, and it is pinned at both
 * verification sites. Changing the string rejects every live creator session at
 * once, and it does so at *runtime* — as `ERR_JWT_CLAIM_VALIDATION_FAILED` on
 * every gated render, in a service that deploys separately from the one that
 * signs. That is the exact failure this module was written to make checkable,
 * so the ugly-but-live value wins over the tidy one.
 */
export const SESSION_AUDIENCES = {
    creator: 'vox-pop-web',
    responder: 'vox-pop-responder',
    api: 'vox-pop-api',
} as const;

/** Audience *name* — the argument callers pass. Never the wire value. */
export type SessionAudience = keyof typeof SESSION_AUDIENCES;

/** Wire value — what lands in the `aud` claim. */
export type SessionAudienceValue = (typeof SESSION_AUDIENCES)[SessionAudience];

/** Every accepted `aud`, for verifiers that take any of them. */
export const ALL_SESSION_AUDIENCES: readonly SessionAudienceValue[] =
    Object.values(SESSION_AUDIENCES);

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
 * Responder access-token lifetime: 12 hours, and **no refresh token at all**.
 *
 * ## Why not 15 minutes
 *
 * The creator TTL is affordable because apps/web has somewhere to put a refresh:
 * `proxy.ts` runs on every navigation, holds the cookies, and can renew
 * in place without any page knowing. apps/public has no such seam, so a
 * 15-minute token there would mean building a renewal path into a surface whose
 * entire value is that it is simple.
 *
 * ## Why not 30 days, which is what `vps_` gave
 *
 * Two reasons, and the second is the one that decided it.
 *
 * First, the responder token is verified *offline* like every other session
 * JWT — so unlike `vps_`, which is resolved by record lookup and dies the
 * instant its document is deleted, its TTL **is** its revocation window. A
 * 30-day offline-verified bearer is a 30-day unrevocable one.
 *
 * Second, and this is what retired the whole question: **the requirement was
 * overstated.** `otp-sessions.ts` justifies its 30 days by arguing that
 * responders return days or weeks later and must not be sent through another
 * Twilio round trip. That reasoning was carried into this design and briefly
 * bought a 30-day responder refresh family. It should not have been. Repeat
 * replying is rare — a listener does not answer prompts all day — so the
 * session that has to survive is a *sitting*, not a month. Twelve hours covers
 * a sitting with room to spare, and an occasional re-verify is the honest price
 * of not keeping a month-long credential alive for a use that does not happen.
 *
 * That is why there is no responder refresh token. Nothing to rotate, nothing
 * to store, nothing to revoke, and no renewal path in apps/public.
 */
export const RESPONDER_SESSION_JWT_TTL_SECONDS = 12 * 60 * 60;

/**
 * Refresh-token lifetime: 5 days, matching the session lifetime that preceded
 * identity phase 2 (`SESSION_DURATION_SECONDS`), so phase 2 changed the
 * mechanism without changing how often a creator has to sign in with Bluesky.
 *
 * Sliding: each rotation issues a fresh 5-day token, so continuous use never
 * expires. The 5 days is therefore a *5-days-idle* limit.
 */
export const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 5;

/**
 * Refresh-token lifetime for a **native** client: 30 days, sliding.
 *
 * ## Why a phone gets six times longer than a browser
 *
 * Because it is the same number `vps_` already gave it, and credential collapse
 * is a change of *mechanism*, not of how often someone has to sign in.
 *
 * `docs/mobile-identity-cutover.md` § 2 argued against moving mobile onto the
 * JWT at all, and its sharpest objection was this one: "a phone app that sits
 * unused over a long weekend comes back to a dead session." Against a flat
 * 5-day family that is correct, and it is not a small regression — re-signing in
 * on mobile means the whole web-brokered AT Protocol ceremony through an in-app
 * browser, which is the heaviest interaction in the product. Nobody would have
 * called that an acceptable price if it had been proposed on its own; it should
 * not become acceptable by arriving as a side effect.
 *
 * ## Why this is not simply a weaker credential
 *
 * The comparison that matters is against what it replaces, not against the
 * browser:
 *
 *   - `vps_` was a 30-day **access** credential — presented on every request,
 *     and revocable only by deleting its record.
 *   - This is a 30-day **refresh** credential. It authenticates nothing; it buys
 *     a 15-minute access token. It rotates on every use, and a replayed token
 *     burns the whole family, which is theft *detection* the opaque token never
 *     had.
 *
 * So the device's exposure window drops from 30 days to 15 minutes, and the
 * 30 days moves to a credential that is stored, rotating, and revocable.
 *
 * ## Why it is not the audience's business
 *
 * apps/mobile is a `creator` — it holds full account access and must, since it
 * *is* the creator app. Idle tolerance is a property of the **client**, not of
 * what the holder is allowed to do, so encoding it as a third audience would put
 * a runtime distinction in a field that exists to carry privilege. The TTL is
 * stored per refresh *family* instead, and rotations preserve it.
 */
export const NATIVE_REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;

/**
 * What kind of client a session is being issued to.
 *
 * Deliberately NOT the audience (see {@link SESSION_AUDIENCES}). The audience
 * says what a holder may *do*; this says how long its refresh family survives
 * idle, which is a question about the device, not the privilege. A browser can
 * be told to sign in again cheaply; a phone cannot.
 */
export type SessionClient = 'browser' | 'native';

/**
 * How long this session's refresh family should live, or `null` when the tier
 * has no refresh token at all.
 *
 * One function so no call site re-derives the rule — the same reason
 * {@link SESSION_POLICY} exists. Responders get `null` regardless of client:
 * that tier's "no renewal" is a modelling decision about sittings, and a native
 * responder (which does not exist today) would not change it.
 */
export function refreshTtlSecondsFor(
    audience: SessionAudience,
    client: SessionClient = 'browser',
): number | null {
    const base = SESSION_POLICY[audience].refreshTtlSeconds;
    if (base === null) return null;
    return client === 'native' ? NATIVE_REFRESH_TOKEN_TTL_SECONDS : base;
}

/** What one audience gets at issuance. */
export interface SessionPolicy {
    /** Access-token lifetime in seconds. */
    accessTtlSeconds: number;
    /**
     * Refresh-token lifetime in seconds, or **null for no refresh token at
     * all** — the session simply ends when the access token expires, and the
     * holder authenticates again.
     */
    refreshTtlSeconds: number | null;
}

/**
 * The whole credential policy, per tier, in one table.
 *
 * Issuance reads this and nothing else; no call site re-derives a lifetime from
 * an `if`. Having it in `@vox-pop/shared` also means the two services that must
 * agree about tokens can read the same numbers rather than each holding an
 * opinion.
 *
 * `refreshTtlSeconds: null` for responders is a real modelling statement, not a
 * placeholder: a responder session is a sitting, and a sitting does not need
 * renewal. See {@link RESPONDER_SESSION_JWT_TTL_SECONDS} for why that replaced
 * a 30-day refresh family.
 */
export const SESSION_POLICY: Record<SessionAudience, SessionPolicy> = {
    creator: {
        accessTtlSeconds: SESSION_JWT_TTL_SECONDS,
        refreshTtlSeconds: REFRESH_TOKEN_TTL_SECONDS,
    },
    responder: {
        accessTtlSeconds: RESPONDER_SESSION_JWT_TTL_SECONDS,
        refreshTtlSeconds: null,
    },
    // No refresh: the API key IS the long-lived credential, and a script swaps
    // it again when the access token expires. Revoking the key therefore ends
    // access within one access TTL.
    api: {
        accessTtlSeconds: SESSION_JWT_TTL_SECONDS,
        refreshTtlSeconds: null,
    },
};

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
 * Prefix on every personal API key.
 *
 * Like {@link REFRESH_TOKEN_PREFIX}, it makes a key recognisable in a log, a
 * bug report or a secret scanner, and lets the exchange route reject the wrong
 * credential class before touching the database. A key is never an access
 * credential either: it is only ever exchanged for an `api`-audience session
 * JWT, so the verifier on every request stays JWT-only.
 */
export const API_KEY_PREFIX = 'vpk_';

/** Prefix for per-user inbound audio webhook bearer tokens (`POST /api/v1/ingest/:id`). */
export const INBOUND_WEBHOOK_TOKEN_PREFIX = 'vpwh_';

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
