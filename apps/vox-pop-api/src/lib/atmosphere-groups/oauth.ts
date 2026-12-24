import { randomBytes } from 'node:crypto';
import {
    createAtprotoAuth,
    type AtprotoAuth,
    type AuthStore,
    type OAuthSession,
    type SignInErrorEvent,
    type SignInEvent,
} from '@bbthorson/atproto-cf-auth/server';
import { grantsScope } from '@bbthorson/atproto-cf-auth/spaces';
import { httpsUrl, type OrgGroupConnection, type OrgGroupSessionStatus } from '@vox-pop/shared/types/records';
import { z } from 'zod';
import {
    createGroupOAuthStore,
    deleteOrgGroup,
    getOrgGroup,
    getOrgGroupByDid,
    updateOrgGroupSessionStatus,
    upsertOrgGroup,
} from '../ports/bindings.js';
import { logger } from '../logger.js';
import { ATGRP_DIALECT } from './dialect.js';

/**
 * Confidential AT Protocol OAuth client for Atmosphere Groups (Phase 6 M1).
 *
 * Unlike personal sign-in (which runs on `apps/web` in `identity` mode and
 * discards OAuth tokens), an organization's Atmosphere Group needs a shared
 * long-lived group-account session (`mode: 'session'`) that `apps/vox-pop-api`
 * can restore via `restore(groupDid)` to write org prompts and reply spaces on
 * the group host.
 *
 * Mount path on `apps/vox-pop-api`: `/api/v1/group-oauth`
 *   - `GET /api/v1/group-oauth/client-metadata.json`
 *   - `GET /api/v1/group-oauth/jwks.json`
 *   - `GET /api/v1/group-oauth/start?t=<one-time-token>`
 *   - `GET /api/v1/group-oauth/callback`
 */

export const GROUP_OAUTH_BASE_PATH = '/api/v1/group-oauth';
const GROUP_OAUTH_SECRET_MIN_LENGTH = 32;
const START_TOKEN_TTL_SECONDS = 300; // 5 minutes
const GROUP_SESSION_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days (confidential client window)

const GroupOAuthContextSchema = z.object({
    orgId: z.string().min(1),
    orgSlug: z.string().min(1),
    mode: z.enum(['create', 'link', 'reauthorize']),
    authorizedByUserId: z.string().min(1),
    authorizedByDid: z.string().optional(),
    requestedHostUrl: httpsUrl().optional(),
    expectedGroupDid: z.string().optional(),
});
export type GroupOAuthContext = z.infer<typeof GroupOAuthContextSchema>;

const GroupOAuthStartPayloadSchema = z.object({
    target: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('server'), server: httpsUrl() }),
        z.object({ kind: z.literal('handle'), handle: z.string().min(1) }),
    ]),
    prompt: z.enum(['create', 'consent']).optional(),
    context: GroupOAuthContextSchema,
});
export type GroupOAuthStartPayload = z.infer<typeof GroupOAuthStartPayloadSchema>;

function webBaseUrl(): string {
    return (process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');
}

function groupOAuthSecret(): string | null {
    const secret = process.env.ATPROTO_GROUP_OAUTH_SECRET?.trim();
    return secret && secret.length >= GROUP_OAUTH_SECRET_MIN_LENGTH ? secret : null;
}

/**
 * Whether an org may link or create a group. Off unless
 * `ATPROTO_GROUP_LINKING=enabled`: the write path has never run against a real
 * `group-host` (`specs/organizations.md` § 5, "Linking is off"). Groups already
 * linked keep working and can be re-authorized or disconnected.
 */
export function groupLinkingEnabled(): boolean {
    return process.env.ATPROTO_GROUP_LINKING?.trim() === 'enabled';
}

export function normalizeGroupHostOrigin(raw: string): string | null {
    try {
        const parsed = new URL(raw.trim());
        const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
        if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost)) {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

export function getDefaultGroupHostUrl(): string | null {
    const raw = process.env.ATPROTO_GROUP_HOST_URL?.trim();
    if (!raw) return null;
    return normalizeGroupHostOrigin(raw);
}

export function getAllowedGroupHosts(): string[] {
    const hosts = new Set<string>();
    const def = getDefaultGroupHostUrl();
    if (def) hosts.add(def);

    const extra = process.env.ATPROTO_GROUP_HOST_ALLOWLIST?.trim();
    if (extra) {
        for (const item of extra.split(',')) {
            const norm = normalizeGroupHostOrigin(item);
            if (norm) hosts.add(norm);
        }
    }
    return [...hosts];
}

function parsePrivateKeys(): Array<string | Record<string, unknown>> | undefined {
    const raw = process.env.ATPROTO_GROUP_OAUTH_PRIVATE_KEYS?.trim();
    if (!raw) return undefined;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            const keys = parsed.filter(
                (entry): entry is string | Record<string, unknown> =>
                    typeof entry === 'string' || (typeof entry === 'object' && entry !== null),
            );
            return keys.length > 0 ? keys : undefined;
        }
        if (typeof parsed === 'object' && parsed !== null) {
            return [parsed as Record<string, unknown>];
        }
        logger.warn('[group-oauth] ATPROTO_GROUP_OAUTH_PRIVATE_KEYS is neither a JWK object nor an array');
        return undefined;
    } catch (err) {
        logger.warn({ err }, '[group-oauth] Failed to parse ATPROTO_GROUP_OAUTH_PRIVATE_KEYS');
        return undefined;
    }
}

export interface GroupOAuthHealth {
    configured: boolean;
    linkingEnabled: boolean;
    confidential: boolean;
    defaultGroupHostUrl: string | null;
    allowedGroupHosts: string[];
}

export function groupOAuthHealth(): GroupOAuthHealth {
    const configured = groupOAuthSecret() !== null;
    const privateKeys = parsePrivateKeys();
    return {
        configured,
        linkingEnabled: configured && groupLinkingEnabled(),
        confidential: Boolean(privateKeys && privateKeys.length > 0),
        defaultGroupHostUrl: getDefaultGroupHostUrl(),
        allowedGroupHosts: getAllowedGroupHosts(),
    };
}

function settingsRedirectUrl(orgSlug: string, params: Record<string, string>): string {
    const url = new URL(`/orgs/${encodeURIComponent(orgSlug)}/settings`, webBaseUrl());
    for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
    }
    return url.toString();
}

function redirect302(location: string): Response {
    return new Response(null, {
        status: 302,
        headers: {
            Location: location,
            'Cache-Control': 'no-store',
        },
    });
}

/**
 * Create a single-use start token stored in `atproto_group_oauth` (5-minute TTL).
 * Returned as a query param on `/api/v1/group-oauth/start?t=...` so the browser
 * navigates top-level to `api.voxpop.audio` and receives a first-party nonce cookie.
 */
export async function createGroupOAuthStartToken(
    payload: GroupOAuthStartPayload,
    store: AuthStore = createGroupOAuthStore(),
): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await store.set(`start:${token}`, JSON.stringify(payload), START_TOKEN_TTL_SECONDS);
    return token;
}

export async function consumeGroupOAuthStartToken(
    token: string,
    store: AuthStore = createGroupOAuthStore(),
): Promise<GroupOAuthStartPayload | null> {
    if (!token || token.length < 16 || token.length > 128) return null;
    const key = `start:${token}`;
    const raw = await store.get(key);
    if (!raw) return null;
    await store.delete(key);
    try {
        const parsed = GroupOAuthStartPayloadSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export interface GroupOAuthClientOptions {
    origin?: string;
    store?: AuthStore;
    /**
     * Keeps work that outlives the response alive (`runAfterResponse`). A
     * request handler must pass it, or the Worker may stop a queue drain
     * partway.
     */
    runAfterResponse?: (work: Promise<unknown>) => void;
}

/** Drain the org's write queue without holding up the response. */
function drainQueueAfterResponse(orgId: string, options: GroupOAuthClientOptions): void {
    // Imported late: `queue.ts` imports this module.
    const work = import('./queue.js')
        .then(({ drainOrgGroupWriteQueue }) => drainOrgGroupWriteQueue(orgId, { origin: options.origin }))
        .catch((err) => {
            logger.warn({ err, orgId }, '[group-oauth] write queue drain failed; the hourly sweep will retry');
        });
    options.runAfterResponse?.(work);
}

/**
 * Build the `@bbthorson/atproto-cf-auth` client for Atmosphere Group sessions.
 * Returns `null` when `ATPROTO_GROUP_OAUTH_SECRET` is unset or too short.
 */
export function getGroupOAuthClient(options: GroupOAuthClientOptions = {}): AtprotoAuth | null {
    const baseSecret = groupOAuthSecret();
    if (!baseSecret) {
        return null;
    }
    const store = options.store ?? createGroupOAuthStore();
    const privateKeys = parsePrivateKeys();
    const allowedHosts = getAllowedGroupHosts();
    const origin = options.origin ?? process.env.API_PUBLIC_URL?.trim();

    let authRef: AtprotoAuth | null = null;

    const auth = createAtprotoAuth({
        appName: 'Vox Pop',
        store,
        secret: `atproto-cf-auth-group:${baseSecret}`,
        basePath: GROUP_OAUTH_BASE_PATH,
        mode: 'session',
        scope: ATGRP_DIALECT.groupSessionScope,
        sessionTtlSeconds: GROUP_SESSION_TTL_SECONDS,
        cookieName: 'voxpop_grp_sid',
        signUpServers: allowedHosts,
        ...(privateKeys ? { privateKeys } : {}),
        ...(origin ? { origin } : {}),
        onSignIn: async (event: SignInEvent) => finishGroupOAuthSignIn(event, authRef!, store, options),
        onSignInError: (event: SignInErrorEvent) => handleGroupOAuthError(event),
    });

    authRef = auth;
    return auth;
}

/** Where `atproto-cf-auth` keeps a DID's OAuth session (its `sessionStore`). */
const sessionKey = (groupDid: string): string => `oauth:${groupDid}`;

/**
 * Whether a group's session is still stored. The OAuth library deletes it when
 * the host refuses it for good, and keeps it when the host merely couldn't be
 * reached. `restore` answers null for both, so this is what tells them apart.
 */
export async function hasStoredGroupSession(
    groupDid: string,
    store: AuthStore = createGroupOAuthStore(),
): Promise<boolean> {
    return Boolean(await store.get(sessionKey(groupDid)));
}

/** Revoke a group's session at its host if it answers, and forget it either way. */
async function dropGroupSession(
    auth: AtprotoAuth | null,
    store: AuthStore,
    groupDid: string,
    origin: string | undefined,
): Promise<void> {
    try {
        const session = await auth?.restore(groupDid, origin ? { origin } : undefined);
        await session?.signOut();
    } catch (err) {
        logger.warn({ err, groupDid }, '[group-oauth] could not revoke the session at its host');
    }
    await store.delete(sessionKey(groupDid));
}

async function finishGroupOAuthSignIn(
    event: SignInEvent,
    auth: AtprotoAuth,
    store: AuthStore,
    options: GroupOAuthClientOptions,
): Promise<Response> {
    const parsedCtx = GroupOAuthContextSchema.safeParse(event.flow.context);
    if (!parsedCtx.success) {
        logger.warn({ context: event.flow.context }, '[group-oauth] Missing or invalid flow context on callback');
        return redirect302(`${webBaseUrl()}/?group_error=invalid_context`);
    }

    const ctx = parsedCtx.data;
    const groupDid = event.user.did;
    const reqOrigin = new URL(event.request.url).origin;

    /** Turn the sign-in down, keeping no session for it. */
    const refuse = async (code: string, detail: Record<string, unknown> = {}): Promise<Response> => {
        logger.warn({ orgId: ctx.orgId, groupDid, mode: ctx.mode, code, ...detail }, '[group-oauth] Sign-in refused');
        await dropGroupSession(auth, store, groupDid, reqOrigin);
        // Re-authorizing replaced the linked group's stored session, and that is
        // now gone, so the link can't be left reading "active".
        if (ctx.mode === 'reauthorize' && ctx.expectedGroupDid === groupDid) {
            await updateOrgGroupSessionStatus(ctx.orgId, 'needs_reauth', {
                sessionError: `Re-authorization was refused (${code}).`,
            });
        }
        return redirect302(settingsRedirectUrl(ctx.orgSlug, { group_error: code }));
    };

    // A start link made before linking was turned off.
    if (ctx.mode !== 'reauthorize' && !groupLinkingEnabled()) return refuse('linking_disabled');

    // On re-authorization, ensure the admin approved the same group DID.
    if (ctx.mode === 'reauthorize' && ctx.expectedGroupDid && groupDid !== ctx.expectedGroupDid) {
        return refuse('group_mismatch', { expected: ctx.expectedGroupDid });
    }

    // Prevent linking the same Atmosphere Group DID to two different Vox Pop orgs.
    const existingByDid = await getOrgGroupByDid(groupDid);
    if (existingByDid && existingByDid.orgId !== ctx.orgId) {
        logger.warn(
            { orgId: ctx.orgId, existingOrgId: existingByDid.orgId, groupDid },
            '[group-oauth] Group DID is already linked to another organization',
        );
        // Not `refuse`: the stored session is keyed by the group's DID, so
        // deleting it would break the org this group does belong to.
        return redirect302(settingsRedirectUrl(ctx.orgSlug, { group_error: 'group_already_linked' }));
    }

    // Which host this is, and what it granted. A link we can't check is no link.
    let groupHostUrl: string | null = null;
    let grantedScope: string | undefined;
    try {
        const session = await auth.restore(groupDid, { origin: reqOrigin });
        if (session) {
            const info = await session.getTokenInfo();
            grantedScope = info.scope;
            groupHostUrl = normalizeGroupHostOrigin(info.aud) ?? normalizeGroupHostOrigin(info.iss);
        }
    } catch (err) {
        logger.warn({ err, groupDid }, '[group-oauth] Could not inspect restored token info on callback');
    }
    if (!groupHostUrl) return refuse('session_unavailable');

    // Any AT Protocol account can sign in here, a person's included. The hosts
    // on the allowlist hold groups and nothing else, which is how we tell.
    if (ctx.mode !== 'reauthorize' && !getAllowedGroupHosts().includes(groupHostUrl)) {
        return refuse('host_not_allowed', { groupHostUrl });
    }

    // A host may grant less than was asked, as it does for an approver whose
    // role can't write. Such a session fails later, on somebody's reply.
    if (!grantsScope(grantedScope, ATGRP_DIALECT.groupSessionScope, groupDid)) {
        return refuse('scope_not_granted', { grantedScope });
    }

    await upsertOrgGroup({
        orgId: ctx.orgId,
        groupDid,
        groupHandle: event.user.handle,
        groupHostUrl,
        dialect: ATGRP_DIALECT.id,
        authorizedByUserId: ctx.authorizedByUserId,
        authorizedByDid: ctx.authorizedByDid,
        grantedScope,
        sessionStatus: 'active',
        sessionError: null,
        lastVerifiedAt: new Date(),
    });

    logger.info(
        { orgId: ctx.orgId, groupDid, groupHostUrl, mode: ctx.mode },
        '[group-oauth] Connected Atmosphere Group to organization',
    );

    drainQueueAfterResponse(ctx.orgId, { ...options, origin: reqOrigin });

    return redirect302(settingsRedirectUrl(ctx.orgSlug, { group: 'connected' }));
}

function handleGroupOAuthError(event: SignInErrorEvent): Response {
    if (event.cause) {
        logger.warn({ err: event.cause, code: event.code }, '[group-oauth] Group OAuth callback failed');
    }
    const parsedCtx = GroupOAuthContextSchema.safeParse(event.flow?.context);
    if (parsedCtx.success) {
        return redirect302(settingsRedirectUrl(parsedCtx.data.orgSlug, { group_error: event.code }));
    }
    return redirect302(`${webBaseUrl()}/?group_error=${encodeURIComponent(event.code)}`);
}

/**
 * Restore the stored group-account `OAuthSession` for an organization's group DID.
 * Used by background/write paths (Phase 6 M2) and session health verification.
 */
export async function restoreGroupSession(
    groupDid: string,
    options: GroupOAuthClientOptions = {},
): Promise<OAuthSession | null> {
    const auth = getGroupOAuthClient(options);
    if (!auth) return null;
    return auth.restore(groupDid, options.origin ? { origin: options.origin } : undefined);
}

/**
 * Classify a group host HTTP error on a write call into the org's session health.
 *
 * Per `docs/atmosphere-groups-spike-2026-12.md`:
 *   - `403 Forbidden`: approving admin lost their role (refresh still succeeds;
 *     detected on write) -> `'needs_reauth'`
 *   - `401 Unauthorized` (`invalid_token`): approving admin was removed or grant
 *     lapsed -> `'revoked'`
 */
export function classifyGroupWriteError(status: number): OrgGroupSessionStatus | null {
    if (status === 403) return 'needs_reauth';
    if (status === 401) return 'revoked';
    return null;
}

export async function recordGroupWriteError(
    orgId: string,
    status: number,
    message: string,
): Promise<OrgGroupConnection | null> {
    const nextStatus = classifyGroupWriteError(status);
    if (!nextStatus) return null;
    return updateOrgGroupSessionStatus(orgId, nextStatus, { sessionError: message });
}

type VerifyGroupResult =
    | { status: 'checked'; connection: OrgGroupConnection }
    | { status: 'not_linked' }
    /** The host didn't answer. Says nothing about the session, so nothing was changed. */
    | { status: 'unreachable' };

/**
 * Verify that the org's stored group OAuth session can still be restored and
 * holds a valid token, updating `session_status` and `last_verified_at`.
 *
 * Only a refusal by the host counts against the session. Marking it broken
 * stops the write queue until an admin steps in, so a network failure must not.
 */
export async function verifyOrgGroupSession(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<VerifyGroupResult> {
    const existing = await getOrgGroup(orgId);
    if (!existing) return { status: 'not_linked' };

    const mark = async (
        status: OrgGroupSessionStatus,
        details: Parameters<typeof updateOrgGroupSessionStatus>[2],
    ): Promise<VerifyGroupResult> => {
        const connection = await updateOrgGroupSessionStatus(orgId, status, details);
        return connection ? { status: 'checked', connection } : { status: 'not_linked' };
    };

    const store = options.store ?? createGroupOAuthStore();
    const auth = getGroupOAuthClient({ ...options, store });
    if (!auth) {
        return mark('needs_reauth', { sessionError: 'Group OAuth is not configured on this server.' });
    }

    let scope: string | null = null;
    try {
        const session = await auth.restore(existing.groupDid, options.origin ? { origin: options.origin } : undefined);
        if (session) scope = (await session.getTokenInfo()).scope;
    } catch (err) {
        logger.warn({ err, orgId, groupDid: existing.groupDid }, '[group-oauth] Session verification failed');
    }
    if (scope === null) {
        if (await hasStoredGroupSession(existing.groupDid, store)) {
            logger.warn({ orgId, groupDid: existing.groupDid }, '[group-oauth] Group host unreachable; status unchanged');
            return { status: 'unreachable' };
        }
        return mark('revoked', {
            sessionError: 'Group OAuth session is missing or expired. An org admin must re-authorize.',
        });
    }

    if (!grantsScope(scope, ATGRP_DIALECT.groupSessionScope, existing.groupDid)) {
        return mark('needs_reauth', {
            sessionError: 'This group has not granted everything Vox Pop needs. An org admin must re-authorize.',
        });
    }
    const result = await mark('active', { sessionError: null, lastVerifiedAt: new Date() });
    drainQueueAfterResponse(orgId, options);
    return result;
}

/**
 * Revoke/drop the stored group OAuth session and unlink the group from the org.
 * Does NOT delete the group on its group host. A person disconnecting goes
 * through `disconnectOrgGroupByOwner` (`org-group-teardown.ts`), which first
 * checks for writes this would strand.
 */
export async function disconnectOrgGroup(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<boolean> {
    const existing = await getOrgGroup(orgId);
    if (!existing) return false;

    const store = options.store ?? createGroupOAuthStore();
    const auth = getGroupOAuthClient({ ...options, store });
    await dropGroupSession(auth, store, existing.groupDid, options.origin);
    return deleteOrgGroup(orgId);
}
