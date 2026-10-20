import { Hono } from 'hono';
import { z } from 'zod';
import { SessionMintResponseSchema, type SessionMintResponse } from 'shared/api-codecs';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { revokeRefreshTokenFamily } from '../../../lib/ports/bindings.js';
import {
    AccountUnavailableError,
    issueSession,
    renewSession,
    resolveLinkedDidClaim,
    type IssuedSession,
} from '../../../lib/identity/issue-session.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * System-auth credential-issuing endpoints, mounted at `/api/v1/system/auth`.
 *
 *   POST /session          — issue a session for a uid.
 *   POST /session/refresh  — spend a refresh token, get a fresh pair.
 *   POST /session/revoke   — end a session (sign-out).
 *
 * ## One issuer
 *
 * None of these mint anything themselves. Every one of them delegates to
 * `lib/identity/issue-session.ts`, which is the single place a credential comes
 * into existence — collapse phase 1. These routes own validation, status codes
 * and the wire shape, and nothing else. A new door calls `issueSession` rather
 * than adding a fourth route here.
 *
 * `POST /browser-session` is **gone**, and so is the opaque `vps_` token it
 * minted. It was a second issuer for a second credential; phase 3 moved every
 * client onto the JWT and phase 4 deleted the credential itself, along with the
 * `includeBrowserToken` flag that briefly folded its minting into `/session`.
 * There is now exactly one thing this service issues.
 *
 * **Every route here requires system-auth, NOT user-auth, and takes a `uid` or
 * a bare token outright.** None of them authenticate anybody; they express an
 * authentication their caller already performed. Reachable by an end user, the
 * first would be a sign-in-as-anyone endpoint. The only caller is apps/web's
 * server — the AT Protocol callback at login, and middleware at refresh.
 *
 * ## What used to be here
 *
 * `POST /mint-session-cookie`, which handed a Firebase ID token to
 * `adminAuth.createSessionCookie`. Identity phase 2 replaced the Firebase
 * session cookie with a JWT this service signs itself (`lib/auth/session-jwt.ts`),
 * which removed the last reason apps/web needed a Firebase ID token at all —
 * and with it the Identity Toolkit REST exchange, its dedicated unrestricted
 * API key, and the `iam.serviceAccounts.signBlob` grant that custom-token
 * minting required.
 *
 * The cookie is still SET by apps/web rather than here, unchanged and for the
 * unchanged reason: `Set-Cookie` is per-origin (see
 * `specs/auth-architecture.md` § Cross-Origin Topology). This service issues
 * credential values; apps/web decides how they are stored in a browser.
 */

const app = new Hono();

// NOTE: the routes below are deliberately NOT IP rate-limited. They are
// system-to-system, called by apps/web's server (authenticated by the shared
// SYSTEM_AUTH_TOKEN via requireSystemAuth). Every caller shares the web
// server's / load-balancer's IP, so an IP-keyed limit would collapse ALL
// logins into one bucket and throttle the whole system. Abuse is gated by the
// shared secret; per-user login rate limiting belongs at the apps/web edge.

// =============================================================================
// Vox Pop session JWT — mint, refresh, revoke (identity phase 2)
// =============================================================================

/**
 * What an issuance answers with.
 *
 * `accessToken` is signed, short-lived and verified **offline** by apps/web on
 * every gated render — that offline property is the whole reason it is a JWT and
 * not another opaque token, since `requireSession()` runs on every protected
 * page and cannot afford a lookup. `refreshToken` is its opposite in every
 * respect: opaque, stored, revocable, and useless as an API credential.
 *
 * `refreshToken` is **optional**, and callers must treat it that way. Responder
 * sessions have none: that tier gets a 12-hour access token and re-authenticates
 * when it ends. See `SESSION_POLICY` in `@vox-pop/shared`.
 *
 * The shape is `SessionMintResponseSchema` from `@vox-pop/shared` rather than a
 * local interface. It was a local interface, and apps/web had a second one that
 * agreed with it — until credential collapse renamed the fields here and
 * apps/web deployed first. Both files typechecked throughout; the mismatch
 * existed only on the wire, where nothing was looking.
 */
type SessionResponse = SessionMintResponse;

/**
 * Project an `IssuedSession` onto the wire, and check it against the contract
 * before it leaves.
 *
 * Parsing our *own* output looks redundant and is not: this is the point where
 * a field rename becomes invisible to everything in this repo. The type system
 * cannot see across the HTTP boundary, so without this the only thing standing
 * between a renamed field and a total login outage is that someone remembered
 * to edit apps/web in the same commit — which is exactly what did not survive
 * a two-service deploy.
 *
 * Throwing is right: a response that does not satisfy the contract cannot be
 * made useful by sending it, and a 500 here is a loud, greppable failure at the
 * source instead of an empty cookie discovered three hops away in a browser.
 */
function toSessionResponse(session: IssuedSession): SessionResponse {
    return SessionMintResponseSchema.parse({
        accessToken: session.accessToken,
        accessExpiresAt: session.accessExpiresAt.toISOString(),
        audience: session.audience,
        ...(session.refreshToken && session.refreshExpiresAt
            ? {
                  refreshToken: session.refreshToken,
                  refreshExpiresAt: session.refreshExpiresAt.toISOString(),
              }
            : {}),
    });
}

const SessionMintRequestSchema = z.object({
    uid: z.string().min(1),
    /**
     * Active org, lifted into the JWT as a claim so RSC can read it without a
     * lookup — the role the Firebase custom claim played. `null` means "no
     * active org"; omitting the field leaves the claim off entirely.
     */
    currentOrg: z.string().min(1).nullish(),
    /*
     * There is deliberately no `did` field here any more.
     *
     * It used to be one, trusted from the body for the same reason `uid` is:
     * the caller holds `SYSTEM_AUTH_TOKEN` and is the only party that saw the
     * ceremony complete. That reasoning does not survive contact with what the
     * claim is *for*. `requireAdmin()` gates the operator console on this claim
     * precisely because only the OAuth door can set it — so a body field made
     * the console reachable by anyone who could reach this route at all,
     * minting `{ uid: <a uid they control>, did: <an admin's DID> }`. One flat
     * secret shared across four Workers is a large set of "anyone".
     *
     * The DID is now resolved from the uid's stored Bluesky identity below, so
     * the claim is a fact about the account rather than an assertion about it.
     * Zod strips the unknown key, which is what lets an apps/web deploy that
     * still sends one get an ordinary session instead of a 400.
     */
    /**
     * Privilege tier — `creator` gets 15 minutes and a refresh family,
     * `responder` gets 12 hours and nothing else. Defaults to `creator`, the
     * higher-privilege-but-shorter-lived tier, because every first-party door
     * except phone OTP is one.
     *
     * Trusted from the request body for the same reason `uid` is: the caller is
     * apps/web's server holding `SYSTEM_AUTH_TOKEN`, and it is the only thing
     * that knows which door the user came through. An end user cannot reach
     * this route to ask for a tier at all — see the file header.
     */
    audience: z.enum(['creator', 'responder']).default('creator'),
    /**
     * Which kind of client this session is for. Sets how long the refresh
     * family survives idle — 5 days for a browser, 30 for a native app — and
     * nothing else. Deliberately semantic rather than a raw TTL: the caller
     * says what it *is*, the server decides what that is worth. A client that
     * could name its own number could name a very large one.
     *
     * Not the audience. apps/mobile is a `creator` and must be; idle tolerance
     * is a property of the device, not of what the holder may do.
     */
    client: z.enum(['browser', 'native']).default('browser'),
});

/**
 * The `did` claim, resolved from the account rather than accepted from the
 * caller.
 *
 * ## Why it is read here and not sent
 *
 * `requireAdmin()` treats this claim as proof that the holder came through the
 * AT Protocol OAuth door (`middleware/admin-auth.ts`), because that is the only
 * door which can prove a DID. A body field turned that proof into a caller
 * assertion: reach this route and you can name any DID you like against any uid
 * you like. The stored value cannot be named — it was written by
 * `/system/atproto/signin` after a ceremony against the user's PDS, and there
 * is no other writer on the login path.
 *
 * ## Responders never get one, even when the account has one
 *
 * A creator who linked Bluesky and then signed in by SMS is the case this
 * guard exists for. `POST /auth/otp/verify` mints in-process and never reaches
 * this route, so today the check is belt-and-braces — but the failure it
 * prevents (an admin session obtainable with a recycled phone number) is
 * exactly the one `admin-auth.ts` says the DID gate exists to make impossible,
 * and a future responder door routed through here would otherwise reintroduce
 * it silently.
 *
 * ## A lookup failure degrades the session; it does not fail the login
 *
 * Without the claim the holder is a signed-in user who cannot reach `/admin` —
 * the same answer the console gives anyone not on the allowlist. Throwing would
 * turn a Neon blip into a total login outage for a claim almost nobody uses.
 */
/**
 * `POST /api/v1/system/auth/session` — mint a session JWT + refresh token for
 * a uid that has just authenticated.
 *
 * The caller is apps/web's AT Protocol callback, which has just completed the
 * OAuth exchange with the user's PDS. See the file header on why every route
 * here is system-auth.
 */
app.post('/session', requireSystemAuth({ callers: ['web'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionMintRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const { uid, currentOrg, audience, client } = validation.data;

    const did = await resolveLinkedDidClaim(uid, audience, c.get('requestId'));

    let session: IssuedSession;
    try {
        session = await issueSession(uid, audience, {
            // Each claim is included only when we actually have one, so an absent
            // value leaves the claim off the token entirely rather than writing an
            // `undefined` the signer would have to interpret.
            claims: {
                ...(currentOrg === undefined ? {} : { currentOrg }),
                ...(did === undefined ? {} : { did }),
            },
            client,
        });
    } catch (err) {
        if (!(err instanceof AccountUnavailableError)) throw err;
        // 403 with a code apps/web maps to its own sign-in message. Logged,
        // because a disabled or deactivated account trying to sign in is
        // worth seeing.
        logger.warn({ requestId: c.get('requestId'), uid, audience, code: err.code }, '[auth] mint refused: account unavailable');
        return c.json(errorEnvelope(c, err.message, { code: err.code }), 403);
    }

    // Every mint, at info. This is the only place a first-party credential
    // comes into existence, and until now it left no trace — which meant the
    // question "who minted an admin session, and for whom" had no answer in
    // the logs at all. `did` is the identity the console gates on, `client`
    // says how long the family lives, and both belong next to the uid.
    logger.info(
        {
            requestId: c.get('requestId'),
            uid,
            did: did ?? null,
            audience,
            client,
        },
        '[auth] session minted',
    );

    return c.json({ success: true, data: toSessionResponse(session) });
});

const SessionRefreshRequestSchema = z.object({
    refreshToken: z.string().min(1),
});

/*
 * `mintBrowserSession` used to live on this schema. It asked for a replacement
 * opaque `vps_` bearer when apps/web found that cookie missing under a session
 * whose refresh token was still good — a state that left the browser rendering
 * fine through RSC while unable to authenticate a single `authenticatedApi`
 * call.
 *
 * Collapse phase 3 removed the condition rather than the symptom: apps/web's
 * readable cookie now holds the access token itself, so an ordinary refresh
 * rewrites it and there is no second credential to mint. The flag had no
 * remaining caller, and a request parameter nothing sends is a trap for the
 * next reader, not a spare part.
 */

/**
 * `POST /api/v1/system/auth/session/refresh` — spend a refresh token, get a
 * new pair.
 *
 * Called from apps/web's middleware when the session JWT is close to expiring.
 *
 * A rejected refresh returns **401 with a `reason`**. The caller redirects to
 * /login either way, but the reasons are kept distinct because only `reused`
 * is a security event: it means a spent token was replayed and the family has
 * been destroyed. `expired`/`unknown` is just an ended session.
 */
app.post('/session/refresh', requireSystemAuth({ callers: ['web'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionRefreshRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    const result = await renewSession(validation.data.refreshToken);
    if (!result.ok) {
        if (result.reason === 'reused') {
            logger.warn('[auth] refresh rejected: token replay, family revoked');
        }
        // Distinct codes rather than one code plus a `reason` field: the
        // envelope's `code` is the contract's machine-readable discriminator,
        // and smuggling a second one alongside it means clients end up parsing
        // two things to make one decision.
        const code = (
            {
                unknown: 'REFRESH_UNKNOWN',
                expired: 'REFRESH_EXPIRED',
                reused: 'REFRESH_REUSED',
            } as const
        )[result.reason];

        return c.json(errorEnvelope(c, 'Refresh token rejected', { code }), 401);
    }

    // The renewed session's audience comes from the stored family, not from
    // this request — see `renewSession`. `currentOrg` is intentionally not
    // carried across, for the reason documented there.
    return c.json({ success: true, data: toSessionResponse(result.session) });
});

const SessionRevokeRequestSchema = z.object({
    refreshToken: z.string().min(1),
});

/**
 * `POST /api/v1/system/auth/session/revoke` — end a session (sign-out).
 *
 * Revokes the token's whole **family**, not just the presented token: a
 * rotation chain's successor would otherwise stay live and the user would not
 * actually be signed out.
 *
 * Always answers 200, including for a token that was never issued. Sign-out
 * must not fail — a client that reads a revoke error as "stay signed in" is
 * worse than a no-op — and a distinguishable 404 would let a caller probe
 * which tokens exist.
 */
app.post('/session/revoke', requireSystemAuth({ callers: ['web'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = SessionRevokeRequestSchema.safeParse(body);
    if (!validation.success) {
        return c.json(
            errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }),
            400,
        );
    }

    await revokeRefreshTokenFamily(validation.data.refreshToken);
    return c.json({ success: true, data: null });
});

export { app as systemAuthMintRoute };
