import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { z } from 'zod';
import { logger } from '../logger.js';
import { spaceUri } from '../space-uri.js';
import { ANTIPHONY_POST_COLLECTION, ATGRP_DIALECT, type GroupHostDialect } from './dialect.js';
import { hasStoredGroupSession, recordGroupWriteError } from './oauth.js';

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
 *     org group session `'revoked'`. Not when the token had merely expired and
 *     refreshing it failed on the way (`refreshWasInterrupted`).
 *
 * Pitfall (spike finding): `com.atproto.space.createRecord` and other space
 * calls on `group-host` 0.9.0 require `repo: groupDid` alongside `space`.
 *
 * The tests check every body here against the released `com.atproto.*` lexicons
 * (`testing/fake-group-host.ts`): a fake that accepts anything is how `type`
 * was once sent for `spaceType`, which no host would have taken.
 */

const GROUP_HOST_TIMEOUT_MS = 10_000;
/** Up to 25 MB going out. */
const GROUP_HOST_UPLOAD_TIMEOUT_MS = 60_000;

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

/**
 * Whether the same call may work later: the session is broken until an admin
 * re-authorizes, or the host was unreachable, failing or busy. Anything else is
 * the host refusing what we sent.
 */
export function isRetryableGroupHostError(res: { status: number; sessionBroken: boolean }): boolean {
    return res.sessionBroken || res.status >= 500 || res.status === 429 || res.status === 408;
}

const UploadBlobResultSchema = z.object({
    blob: z.object({ ref: z.object({ $link: z.string().min(1) }) }),
});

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
    return sendToGroupHost(session, orgId, path, {
        contentType: 'application/json',
        body: JSON.stringify(body),
        timeoutMs: GROUP_HOST_TIMEOUT_MS,
    });
}

/**
 * Whether a 401 means only that the token needed refreshing and the refresh
 * didn't get through. The OAuth session answers with the original 401 then, and
 * keeps itself stored; when the host refuses it for good, it is deleted.
 */
async function refreshWasInterrupted(session: OAuthSession, res: Response): Promise<boolean> {
    if (!res.headers.get('WWW-Authenticate')?.includes('error="invalid_token"')) return false;
    return hasStoredGroupSession(session.did).catch(() => false);
}

async function sendToGroupHost(
    session: OAuthSession,
    orgId: string,
    path: string,
    request: { contentType: string; body: BodyInit; timeoutMs: number },
): Promise<GroupHostResult<unknown>> {
    let res: Response;
    try {
        res = await session.fetchHandler(path, {
            method: 'POST',
            headers: {
                'Content-Type': request.contentType,
                Accept: 'application/json',
            },
            body: request.body,
            signal: AbortSignal.timeout(request.timeoutMs),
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

        if (res.status === 401 && (await refreshWasInterrupted(session, res))) {
            logger.warn({ orgId, path }, '[group-host] token refresh failed to reach the host');
            return { ok: false, status: 503, error: 'RefreshInterrupted', message, sessionBroken: false };
        }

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

/**
 * Upload audio to the group's account, so a record there may reference it.
 * `cid` is the blob the record will name; an upload that comes back as anything
 * else could never satisfy the record, so it is an error here.
 */
export async function uploadGroupBlob(input: {
    session: OAuthSession;
    orgId: string;
    bytes: ArrayBuffer;
    mimeType: string;
    cid: string;
}): Promise<GroupHostResult<void>> {
    const res = await sendToGroupHost(input.session, input.orgId, '/xrpc/com.atproto.repo.uploadBlob', {
        // The bare type: scopes are matched on it, and `;codecs=opus` isn't part of one.
        contentType: input.mimeType.split(';', 1)[0].trim().toLowerCase(),
        body: input.bytes,
        timeoutMs: GROUP_HOST_UPLOAD_TIMEOUT_MS,
    });
    if (!res.ok) return res;

    const validated = UploadBlobResultSchema.safeParse(res.data);
    if (!validated.success || validated.data.blob.ref.$link !== input.cid) {
        return {
            ok: false,
            status: 422,
            error: 'BlobMismatch',
            message: 'The group host stored different audio than the record names',
            sessionBroken: false,
        };
    }
    return { ok: true, data: undefined };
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
        spaceType: dialect.spaces.replies,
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
    return writeGroupReplyRecord('/xrpc/com.atproto.space.createRecord', input);
}

/**
 * Write a reply whether or not it is already there. For the queue, whose last
 * attempt may have written it and then failed: `createRecord` would answer
 * `RecordAlreadyExists` from then on.
 */
export async function putGroupReplyRecord(input: {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
    spaceUri: string;
    record: Record<string, unknown>;
    rkey: string;
}): Promise<GroupHostResult<{ uri: string; cid: string }>> {
    return writeGroupReplyRecord('/xrpc/com.atproto.space.putRecord', input);
}

async function writeGroupReplyRecord(
    path: string,
    input: {
        session: OAuthSession;
        orgId: string;
        groupDid: string;
        spaceUri: string;
        record: Record<string, unknown>;
        rkey?: string;
    },
): Promise<GroupHostResult<{ uri: string; cid: string }>> {
    // `repo: input.groupDid` is required alongside `space` on group-host 0.9.0.
    const res = await callGroupHostXrpc(input.session, input.orgId, path, {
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
            message: 'Group host returned an invalid response to a reply write',
            sessionBroken: false,
        };
    }
    return { ok: true, data: validated.data };
}

/** Succeeds when the reply, or its whole space, is already gone. */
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
    if (!res.ok && res.error !== 'RecordNotFound' && res.error !== 'SpaceNotFound') return res;
    return { ok: true, data: undefined };
}

/** Delete a prompt's reply space and every reply in it. Succeeds when it is already gone. */
export async function deleteGroupReplySpace(input: {
    session: OAuthSession;
    orgId: string;
    spaceUri: string;
}): Promise<GroupHostResult<void>> {
    const res = await callGroupHostXrpc(input.session, input.orgId, '/xrpc/com.atproto.space.deleteSpace', {
        space: input.spaceUri,
    });
    if (!res.ok && res.error !== 'SpaceNotFound') return res;
    return { ok: true, data: undefined };
}
