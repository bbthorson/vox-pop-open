import { randomBytes } from 'node:crypto';
import {
    createAtprotoAuth,
    type AtprotoAuth,
    type AuthStore,
    type OAuthSession,
    type SignInErrorEvent,
    type SignInEvent,
} from '@bbthorson/atproto-cf-auth/server';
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
    confidential: boolean;
    defaultGroupHostUrl: string | null;
    allowedGroupHosts: string[];
}

export function groupOAuthHealth(): GroupOAuthHealth {
    const configured = groupOAuthSecret() !== null;
    const privateKeys = parsePrivateKeys();
    return {
        configured,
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
        onSignIn: async (event: SignInEvent) => finishGroupOAuthSignIn(event, authRef!, store),
        onSignInError: (event: SignInErrorEvent) => handleGroupOAuthError(event),
    });

    authRef = auth;
    return auth;
}

async function finishGroupOAuthSignIn(
    event: SignInEvent,
    auth: AtprotoAuth,
    store: AuthStore,
): Promise<Response> {
    const parsedCtx = GroupOAuthContextSchema.safeParse(event.flow.context);
    if (!parsedCtx.success) {
        logger.warn({ context: event.flow.context }, '[group-oauth] Missing or invalid flow context on callback');
        return redirect302(`${webBaseUrl()}/?group_error=invalid_context`);
    }

    const ctx = parsedCtx.data;
    const groupDid = event.user.did;
    const reqOrigin = new URL(event.request.url).origin;

    // On re-authorization, ensure the admin approved the same group DID.
    if (ctx.mode === 'reauthorize' && ctx.expectedGroupDid && groupDid !== ctx.expectedGroupDid) {
        logger.warn(
            { orgId: ctx.orgId, expected: ctx.expectedGroupDid, actual: groupDid },
            '[group-oauth] Re-authorization returned a different group DID',
        );
        await store.delete(`sess:${groupDid}`).catch(() => undefined);
        return redirect302(settingsRedirectUrl(ctx.orgSlug, { group_error: 'group_mismatch' }));
    }

    // Prevent linking the same Atmosphere Group DID to two different Vox Pop orgs.
    const existingByDid = await getOrgGroupByDid(groupDid);
    if (existingByDid && existingByDid.orgId !== ctx.orgId) {
        logger.warn(
            { orgId: ctx.orgId, existingOrgId: existingByDid.orgId, groupDid },
            '[group-oauth] Group DID is already linked to another organization',
        );
        await store.delete(`sess:${groupDid}`).catch(() => undefined);
        return redirect302(settingsRedirectUrl(ctx.orgSlug, { group_error: 'group_already_linked' }));
    }

    // Inspect the stored session to capture the host origin and granted scope.
    let groupHostUrl = ctx.requestedHostUrl;
    let grantedScope: string | undefined;
    try {
        const session = await auth.restore(groupDid, { origin: reqOrigin });
        if (session) {
            const info = await session.getTokenInfo();
            grantedScope = info.scope;
            const candidate = normalizeGroupHostOrigin(info.aud) ?? normalizeGroupHostOrigin(info.iss);
            if (candidate) groupHostUrl = candidate;
        }
    } catch (err) {
        logger.warn({ err, groupDid }, '[group-oauth] Could not inspect restored token info on callback');
    }

    if (!groupHostUrl) {
        groupHostUrl = getDefaultGroupHostUrl() ?? reqOrigin;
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

    void import('./queue.js')
        .then(({ drainOrgGroupWriteQueue }) => drainOrgGroupWriteQueue(ctx.orgId, { origin: reqOrigin }))
        .catch((err) => {
            logger.warn({ err, orgId: ctx.orgId }, '[group-oauth] Best-effort write queue drain failed after sign-in');
        });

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

/**
 * Verify that the org's stored group OAuth session can still be restored and
 * holds a valid token, updating `session_status` and `last_verified_at`.
 */
export async function verifyOrgGroupSession(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<OrgGroupConnection | null> {
    const existing = await getOrgGroup(orgId);
    if (!existing) return null;

    const auth = getGroupOAuthClient(options);
    if (!auth) {
        return updateOrgGroupSessionStatus(orgId, 'needs_reauth', {
            sessionError: 'Group OAuth is not configured on this server.',
        });
    }

    try {
        const session = await auth.restore(existing.groupDid, options.origin ? { origin: options.origin } : undefined);
        if (!session) {
            return updateOrgGroupSessionStatus(orgId, 'revoked', {
                sessionError: 'Group OAuth session is missing or expired. An org admin must re-authorize.',
            });
        }
        await session.getTokenInfo();
        const updated = await updateOrgGroupSessionStatus(orgId, 'active', {
            sessionError: null,
            lastVerifiedAt: new Date(),
        });
        void import('./queue.js')
            .then(({ drainOrgGroupWriteQueue }) => drainOrgGroupWriteQueue(orgId, options))
            .catch((err) => {
                logger.warn({ err, orgId }, '[group-oauth] Best-effort write queue drain failed after verify');
            });
        return updated;
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Group OAuth session verification failed';
        logger.warn({ err, orgId, groupDid: existing.groupDid }, '[group-oauth] Session verification failed');
        return updateOrgGroupSessionStatus(orgId, 'revoked', {
            sessionError: msg,
        });
    }
}

/**
 * Revoke/drop the stored group OAuth session and unlink the group from the org.
 * Does NOT delete the group on its group host.
 */
export async function disconnectOrgGroup(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<boolean> {
    const existing = await getOrgGroup(orgId);
    if (!existing) return false;

    const store = options.store ?? createGroupOAuthStore();
    const auth = getGroupOAuthClient({ ...options, store });
    if (auth) {
        try {
            const session = await auth.restore(
                existing.groupDid,
                options.origin ? { origin: options.origin } : undefined,
            );
            if (session) {
                await session.signOut().catch(() => undefined);
            }
        } catch {
            // Best-effort sign-out; always delete local session key below.
        }
    }
    await store.delete(`sess:${existing.groupDid}`).catch(() => undefined);
    return deleteOrgGroup(orgId);
}
