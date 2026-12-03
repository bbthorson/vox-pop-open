import { SESSION_POLICY, type SessionAudience, type SessionClient } from '@vox-pop/shared';
import { accessTokenIssuer, refreshTokenStore } from './adapters.js';
import { getAccountBlock, getLinkedDid } from '../ports/bindings.js';
import { logger } from '../logger.js';
import type { AccessTokenClaims } from './ports.js';
import type { ErrorCode } from '../error-codes.js';

/**
 * **The** issuer. One function, N doors — credential collapse § 2.
 *
 * ## What a "door" is, and why it is not a credential type
 *
 * Three flows authenticate a human: AT Protocol OAuth (apps/web), phone OTP
 * (apps/public), and the mobile handoff-code redemption. Before this module each
 * one reached for its own minting call and got a differently-shaped credential
 * back, which is how the system ended up with two answers to "am I signed in?"
 * that could disagree — and a disagreement between the login page and the
 * dashboard is not a wrong answer, it is an infinite redirect loop.
 *
 * A door proves *who you are*. What you get for it is this function's decision
 * and nobody else's. Doors multiply freely; the credential does not.
 *
 * ## Composition, not implementation
 *
 * Nothing here signs, verifies, or stores anything. It composes the three roles
 * in `ports.ts` — generate, check, store — through the bindings in
 * `adapters.ts`. That is what keeps "which backend holds refresh tokens" a
 * one-file question.
 *
 * ## What comes back depends on the tier
 *
 * `SESSION_POLICY` decides, and it is the only thing that does:
 *
 *   - **creator** — a 15-minute access token plus a rotating refresh family.
 *     apps/web renews in middleware; apps/mobile renews through a single-flight
 *     mutex of its own. The family lives 5 days idle for a browser and 30 for a
 *     native client (`client`), which is the one thing about a session that
 *     follows the device rather than the tier.
 *   - **responder** — a 12-hour access token and **nothing else**. A responder
 *     session is a sitting, not a subscription; when it ends, the next reply
 *     starts with another OTP. No rotation, no stored record, no renewal path
 *     in apps/public.
 *
 * `refreshToken` is therefore optional on the result, and callers must treat it
 * that way rather than assuming the creator shape.
 */

export interface IssueSessionOptions {
    /**
     * Claims to carry on the access token. Only `currentOrg` today, and it is
     * meaningful for creators alone — a responder has no org.
     */
    claims?: AccessTokenClaims;
    /**
     * Which kind of client this session is for. Sets the refresh family's idle
     * lifetime and nothing else — never the audience, never what the holder may
     * do. Defaults to `browser`, the shorter-lived option, so a caller that
     * forgets gets the conservative answer.
     */
    client?: SessionClient;
}

export interface IssuedSession {
    /** Signed session JWT. The only credential a client ever presents to an API. */
    accessToken: string;
    accessExpiresAt: Date;
    /**
     * Opaque `vpr_`. Buys a new access token and nothing else.
     *
     * **Absent for audiences whose policy sets `refreshTtlSeconds: null`** —
     * responders today. Not an error case; that tier has no renewal by design.
     */
    refreshToken?: string;
    refreshExpiresAt?: Date;
    /** The tier both tokens were minted for. */
    audience: SessionAudience;
}

export const ACCOUNT_DISABLED_CODE = 'account_disabled' satisfies ErrorCode;

/**
 * Not in the public registry (`error-codes.ts`): no public operation can return
 * it. `POST /auth/token` cannot, because deactivation revokes every API key, so
 * a deactivated account's key is already `invalid_api_key`.
 */
export const ACCOUNT_DEACTIVATED_CODE = 'account_deactivated';

/**
 * Thrown by {@link issueSession} for an account that may not sign in. Callers
 * answer 403 with `err.code`, so a client can say why rather than "try again".
 */
export abstract class AccountUnavailableError extends Error {
    abstract readonly code: typeof ACCOUNT_DISABLED_CODE | typeof ACCOUNT_DEACTIVATED_CODE;
}

/** An operator disabled the account from the console. */
export class AccountDisabledError extends AccountUnavailableError {
    readonly code = ACCOUNT_DISABLED_CODE;
    constructor() {
        super('This account has been disabled');
        this.name = 'AccountDisabledError';
    }
}

/**
 * Its owner deactivated the account. Restoring it is an operator's job, so the
 * message says where to ask; the clients show their own copy for the code.
 */
export class AccountDeactivatedError extends AccountUnavailableError {
    readonly code = ACCOUNT_DEACTIVATED_CODE;
    constructor() {
        super('This account was deactivated. Contact support to restore it.');
        this.name = 'AccountDeactivatedError';
    }
}

/**
 * Issue a session for a uid that has **already** been authenticated.
 *
 * This function authenticates nobody. It expresses an authentication its caller
 * performed, which is why every route that reaches it is system-auth gated —
 * reachable by an end user, it would be a sign-in-as-anyone endpoint.
 */
export async function issueSession(
    uid: string,
    audience: SessionAudience,
    options: IssueSessionOptions = {},
): Promise<IssuedSession> {
    const { claims = {}, client = 'browser' } = options;

    // The one check every door passes through, which is why it is here and not
    // in the routes. Fails closed: a lookup error throws like any other, and a
    // login that cannot confirm the account is live does not complete.
    const block = await getAccountBlock(uid);
    if (block === 'disabled') throw new AccountDisabledError();
    if (block === 'deactivated') throw new AccountDeactivatedError();

    const wantsRefresh = SESSION_POLICY[audience].refreshTtlSeconds !== null;

    // Concurrent because they are independent writes and a login is on the
    // interactive path. A partial failure throws, leaving at most one orphaned
    // record that expires on its own schedule — better than serialising every
    // login to avoid it.
    const [access, refresh] = await Promise.all([
        accessTokenIssuer.issue(uid, audience, claims),
        wantsRefresh ? refreshTokenStore.create(uid, audience, client) : null,
    ]);

    return {
        accessToken: access.token,
        accessExpiresAt: access.expiresAt,
        audience,
        ...(refresh
            ? { refreshToken: refresh.token, refreshExpiresAt: refresh.expiresAt }
            : {}),
    };
}

export type RenewSessionResult =
    | { ok: true; uid: string; session: IssuedSession }
    | { ok: false; reason: 'unknown' | 'expired' | 'reused' };

/**
 * Spend a refresh token for a fresh session — the other half of the issuer.
 *
 * Lives here rather than in the route for the reason `issueSession` does: the
 * audience is a property of the *family*, read from the stored record, and a
 * route that re-derived it from the request would be letting the client choose
 * its own privilege tier. The store hands it back; this passes it straight
 * through to the new access token.
 *
 * `currentOrg` is deliberately NOT carried across a renewal. Re-reading it would
 * cost a lookup on a path whose whole purpose is to be cheap, and an org switch
 * already forces its own re-issue.
 *
 * There is no second credential to mint here, or anywhere. A renewal could
 * briefly ask for an opaque `vps_` bearer, for a caller that had lost its
 * browser-token cookie; collapse phase 4 deleted that credential outright, so
 * both halves of a session — the access token and its successor refresh token —
 * come out of this one call.
 */
export async function renewSession(refreshToken: string): Promise<RenewSessionResult> {
    const rotated = await refreshTokenStore.rotate(refreshToken);
    if (!rotated.ok) return { ok: false, reason: rotated.reason };

    const block = await getAccountBlock(rotated.uid);
    if (block) {
        await refreshTokenStore.revokeFamily(rotated.next.token);
        logger.warn({ uid: rotated.uid, block }, '[auth] refresh rejected: account is blocked');
        return { ok: false, reason: 'unknown' };
    }

    const did = await resolveLinkedDidClaim(rotated.uid, rotated.audience);
    const access = await accessTokenIssuer.issue(
        rotated.uid,
        rotated.audience,
        did === undefined ? {} : { did },
    );

    return {
        ok: true,
        uid: rotated.uid,
        session: {
            accessToken: access.token,
            accessExpiresAt: access.expiresAt,
            refreshToken: rotated.next.token,
            refreshExpiresAt: rotated.next.expiresAt,
            audience: rotated.audience,
        },
    };
}

/**
 * The `did` claim for a session, read from the account's stored Bluesky link.
 *
 * Shared by the mint and by {@link renewSession}. The renewal used to issue its
 * access token with no claims at all, so an admin session lost `did` at the
 * first refresh, 15 minutes in, and `requireAdmin()` began answering 404.
 * Re-reading it (rather than copying it off the old token) keeps the claim a
 * fact about the uid: unlinking Bluesky, or losing admin, takes effect at the
 * next renewal.
 *
 * Creators only. A responder session never carries it, even when the account
 * has a DID, because the phone door must never reach the admin gate. A failed
 * lookup degrades the session instead of failing it: without the claim the
 * holder is a signed-in user who cannot reach `/admin`, and a database blip
 * should not become a sign-in outage.
 */
export async function resolveLinkedDidClaim(
    uid: string,
    audience: SessionAudience,
    requestId?: string,
): Promise<string | undefined> {
    if (audience !== 'creator') return undefined;

    try {
        return (await getLinkedDid(uid)) ?? undefined;
    } catch (err) {
        logger.error(
            { err, requestId, uid },
            '[auth] linked-DID lookup failed; issuing without the did claim',
        );
        return undefined;
    }
}
