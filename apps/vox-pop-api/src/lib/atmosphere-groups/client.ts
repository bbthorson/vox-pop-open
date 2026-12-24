import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { z } from 'zod';
import { logger } from '../logger.js';
import { spaceUri } from '../space-uri.js';
import { ANTIPHONY_POST_COLLECTION, ATGRP_DIALECT, type GroupHostDialect } from './dialect.js';
import { recordGroupWriteError } from './oauth.js';

/**
 * Group-host XRPC write client for Atmosphere Groups Phase 6 Milestone 2
 * (`specs/organizations.md` § 5, `docs/atmosphere-groups-spike-2026-12.md`).
 *
 * Every call uses the stored group-account `OAuthSession`'s `fetchHandler`
 * (DPoP-signed, auto-refreshing against the group host).
 *
 * Write-error health classification (spike finding #5):
 *   - `403 Forbidden`: approving admin lost their role (refresh still succeeds;
 *     only detected on write) -> marks org group session `'needs_reauth'`.
 *   - `401 Unauthorized`: approving admin was removed or grant lapsed -> marks
 *     org group session `'revoked'`.
 *
 * Pitfall (spike finding): `com.atproto.space.createRecord` and other space
 * calls on `group-host` 0.9.0 require `repo: groupDid` alongside `space`.
 */

const GROUP_HOST_TIMEOUT_MS = 10_000;

export function replySpaceUriForGroup(
    groupDid: string,
    promptRkey: string,
    dialect: GroupHostDialect = ATGRP_DIALECT,
): string {
    return spaceUri(groupDid, { type: dialect.spaces.replies, skey: promptRkey });
}

export type GroupHostResult<T> =
    | { ok: true; data: T }
    | {
          ok: false;
          status: number;
          error: string;
          message: string;
          sessionBroken: boolean;
      };

const XrpcErrorSchema = z.object({
    error: z.string().optional(),
    message: z.string().optional(),
});

const CreateRecordResultSchema = z.object({
    uri: z.string().min(1),
    cid: z.string().min(1),
});

async function callGroupHostXrpc(
    session: OAuthSession,
    orgId: string,
    path: string,
    body: unknown,
): Promise<GroupHostResult<unknown>> {
    let res: Response;
    try {
        res = await session.fetchHandler(path, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(GROUP_HOST_TIMEOUT_MS),
        });
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Group host request failed';
        logger.warn({ err, orgId, path }, '[group-host] XRPC transport error');
        return { ok: false, status: 502, error: 'TransportError', message, sessionBroken: false };
    }

    const text = await res.text().catch(() => '');
    let parsed: unknown = undefined;
    if (text) {
        try {
            parsed = JSON.parse(text);
        } catch {
            parsed = undefined;
        }
    }

    if (!res.ok) {
        const errParsed = XrpcErrorSchema.safeParse(parsed);
        const error = errParsed.success && errParsed.data.error ? errParsed.data.error : `Http${res.status}`;
        const message =
            errParsed.success && errParsed.data.message
                ? errParsed.data.message
                : text || `Group host returned HTTP ${res.status}`;

        const sessionBroken = res.status === 401 || res.status === 403;
        if (sessionBroken) {
            try {
                await recordGroupWriteError(orgId, res.status, message);
            } catch (err) {
                logger.warn({ err, orgId, status: res.status }, '[group-host] Failed to record session write error');
            }
        }
        return { ok: false, status: res.status, error, message, sessionBroken };
    }

    return { ok: true, data: parsed };
}

export async function createGroupPromptRecord(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    record: Record<string, unknown>;
    rkey?: string;
}): Promise<GroupHostResult<{ uri: string; cid: string }>> {
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.repo.createRecord', {
        repo: input.groupDid,
        collection: ANTIPHONY_POST_COLLECTION,
        ...(input.rkey ? { rkey: input.rkey } : {}),
        record: input.record,
    });
    if (!res.ok) return res;

    const validated = CreateRecordResultSchema.safeParse(res.data);
    if (!validated.success) {
        return {
            ok: false,
            status: 502,
            error: 'InvalidResponse',
            message: 'Group host returned an invalid createRecord response',
            sessionBroken: false,
        };
    }
    return { ok: true, data: validated.data };
}

export async function deleteGroupPromptRecord(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    rkey: string;
}): Promise<GroupHostResult<void>> {
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.repo.deleteRecord', {
        repo: input.groupDid,
        collection: ANTIPHONY_POST_COLLECTION,
        rkey: input.rkey,
    });
    if (!res.ok) return res;
    return { ok: true, data: undefined };
}

export async function ensureGroupReplySpace(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    promptRkey: string;
    dialect?: GroupHostDialect;
}): Promise<GroupHostResult<{ spaceUri: string }>> {
    const dialect = input.dialect ?? ATGRP_DIALECT;
    const spaceUri = replySpaceUriForGroup(input.groupDid, input.promptRkey, dialect);

    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.space.createSpace', {
        repo: input.groupDid,
        type: dialect.spaces.replies,
        skey: input.promptRkey,
        policy: dialect.buildReplySpacePolicy(),
    });
    if (!res.ok) {
        if (
            res.status === 409 ||
            res.error === 'SpaceAlreadyExists' ||
            res.error === 'AlreadyExists' ||
            res.message.toLowerCase().includes('already exists')
        ) {
            return { ok: true, data: { spaceUri } };
        }
        return res;
    }

    return { ok: true, data: { spaceUri } };
}

export async function createGroupReplyRecord(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    spaceUri: string;
    record: Record<string, unknown>;
    rkey?: string;
}): Promise<GroupHostResult<{ uri: string; cid: string }>> {
    // `repo: input.groupDid` is required alongside `space` on group-host 0.9.0.
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.space.createRecord', {
        repo: input.groupDid,
        space: input.spaceUri,
        collection: ANTIPHONY_POST_COLLECTION,
        ...(input.rkey ? { rkey: input.rkey } : {}),
        record: input.record,
    });
    if (!res.ok) return res;

    const validated = CreateRecordResultSchema.safeParse(res.data);
    if (!validated.success) {
        return {
            ok: false,
            status: 502,
            error: 'InvalidResponse',
            message: 'Group host returned an invalid space.createRecord response',
            sessionBroken: false,
        };
    }
    return { ok: true, data: validated.data };
}

export async function deleteGroupReplyRecord(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    spaceUri: string;
    rkey: string;
}): Promise<GroupHostResult<void>> {
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.space.deleteRecord', {
        repo: input.groupDid,
        space: input.spaceUri,
        collection: ANTIPHONY_POST_COLLECTION,
        rkey: input.rkey,
    });
    if (!res.ok) return res;
    return { ok: true, data: undefined };
}

export async function deleteGroupReplySpace(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    spaceUri: string;
}): Promise<GroupHostResult<void>> {
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.space.deleteSpace', {
        repo: input.groupDid,
        space: input.spaceUri,
    });
    if (!res.ok) return res;
    return { ok: true, data: undefined };
}
