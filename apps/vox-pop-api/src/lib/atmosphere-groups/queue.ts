import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import { z } from 'zod';
import { getRemotePost, registerRemotePost, unregisterRemotePost } from '../antiphony-remote-posts.js';
import { denoiseClassForOrg } from '../denoise-class.js';
import { logger } from '../logger.js';
import {
    claimOrgGroupWrite,
    countOrgGroupWrites,
    deleteOrgRemoteReply,
    deletePostAppState,
    enqueueOrgGroupWrite,
    finishOrgGroupWrite,
    getOrgGroup,
    getOrgGroupWrite,
    getOrgPromptOwnership,
    listOrgGroupWrites,
    listOrgIdsWithGroupWrites,
    markOrgGroupWriteAttempt,
    recordOrgRemoteReply,
    setOrgPromptReplySpaceUri,
    updateOrgGroupSessionStatus,
    type OrgGroupQueuedWrite,
} from '../ports/bindings.js';
import { runReplyFollowUps } from '../reply-follow-ups.js';
import { spaceRecordUri } from '../space-uri.js';
import {
    deleteGroupReplyRecord,
    ensureGroupReplySpace,
    putGroupReplyRecord,
    type GroupHostResult,
} from './client.js';
import { ANTIPHONY_POST_COLLECTION, VOX_POP_REPLY_SPACE_TYPE } from './dialect.js';
import { hasStoredGroupSession, restoreGroupSession, type GroupOAuthClientOptions } from './oauth.js';
import { uploadRecordAudio } from './record-audio.js';

/**
 * The group write queue: replies the group host hasn't got yet, and replies it
 * still has to give up.
 *
 * - `reply`: recorded while the org's group session was broken, or while the
 *   host or Antiphony was failing.
 * - `delete_reply`: deleted by its author, or by an account erasure. The row is
 *   written before anything we'd need to find the reply again is dropped, so a
 *   broken session delays the delete and never forgets it.
 *
 * Drained after an admin re-authorizes or verifies the session, and hourly
 * (`drainAllOrgGroupWriteQueues`, `worker.ts`). Every step can be repeated, so a
 * run that dies partway is finished by the next. A run holds a lease on each
 * row it works on (`claimOrgGroupWrite`), so no two work on the same reply.
 */

const QueuedGroupReplyPayloadSchema = z.object({
    rkey: z.string().min(1),
    authorUid: z.string().min(1),
    authorDid: z.string().optional(),
    /** The group the prompt lives on. The org may have linked another since. */
    groupDid: z.string().min(1),
    record: z.record(z.string(), z.unknown()),
});

const QueuedReplyRemovalPayloadSchema = z.object({
    rkey: z.string().min(1),
    groupDid: z.string().min(1),
    spaceUri: z.string().min(1),
});

interface DrainQueueResult {
    drained: number;
    failed: number;
    remaining: number;
}

/** `stop`: the session is broken, so nothing else in this run can work either. */
type StepResult = { ok: true } | { ok: false; message: string; stop?: boolean };

interface OrgSession {
    session: OAuthSession;
    orgId: string;
    groupDid: string;
}

/** Queue a reply for the group host. `rkey` becomes its post id. */
export async function queueGroupReply(input: {
    rkey: string;
    orgId: string;
    promptPostId: string;
    groupDid: string;
    authorUid: string;
    authorDid?: string;
    record: Record<string, unknown>;
}): Promise<void> {
    const { rkey, orgId, promptPostId, groupDid, authorUid, authorDid, record } = input;
    await enqueueOrgGroupWrite({
        id: rkey,
        orgId,
        promptPostId,
        kind: 'reply',
        payload: { rkey, authorUid, ...(authorDid ? { authorDid } : {}), groupDid, record },
    });
}

/**
 * Queue taking a reply off the group host, replacing its queued write if it has
 * one. The payload names the record and nobody: it may outlive the account
 * whose reply it was.
 */
export async function queueGroupReplyRemoval(input: {
    postId: string;
    orgId: string;
    promptPostId: string;
    groupDid: string;
    spaceUri: string;
}): Promise<void> {
    await enqueueOrgGroupWrite({
        id: input.postId,
        orgId: input.orgId,
        promptPostId: input.promptPostId,
        kind: 'delete_reply',
        payload: { rkey: input.postId, groupDid: input.groupDid, spaceUri: input.spaceUri },
    });
}

/** The group a queued reply is bound for, or null for a payload that can't be read. */
export function queuedReplyTarget(item: OrgGroupQueuedWrite): { authorUid: string; groupDid: string } | null {
    const parsed = QueuedGroupReplyPayloadSchema.safeParse(item.payload);
    return parsed.success ? { authorUid: parsed.data.authorUid, groupDid: parsed.data.groupDid } : null;
}

const hostFailure = (res: Exclude<GroupHostResult<unknown>, { ok: true }>): StepResult => ({
    ok: false,
    message: res.message,
    stop: res.sessionBroken,
});

async function writeQueuedReply(org: OrgSession, item: OrgGroupQueuedWrite): Promise<StepResult> {
    const parsed = QueuedGroupReplyPayloadSchema.safeParse(item.payload);
    if (!parsed.success) return { ok: false, message: 'Invalid queued reply payload' };
    const payload = parsed.data;
    if (payload.groupDid !== org.groupDid) {
        return { ok: false, message: `This reply belongs to group ${payload.groupDid}, which is no longer linked` };
    }

    const ensured = await ensureGroupReplySpace({ ...org, promptRkey: item.promptPostId });
    if (!ensured.ok) return hostFailure(ensured);
    const { spaceUri } = ensured.data;
    await setOrgPromptReplySpaceUri(item.promptPostId, spaceUri).catch(() => undefined);

    const uploaded = await uploadRecordAudio({
        c: null,
        session: org.session,
        orgId: org.orgId,
        embed: payload.record.embed,
        actingActor: payload.authorUid,
    });
    if (!uploaded.ok) return hostFailure(uploaded);

    const written = await putGroupReplyRecord({ ...org, spaceUri, rkey: payload.rkey, record: payload.record });
    if (!written.ok) return hostFailure(written);

    const registered = await registerRemotePost(null, {
        uri: written.data.uri,
        cid: written.data.cid,
        record: payload.record,
        bytesFrom: 'upload',
        // Queued org replies: the org pays, so its plan picks the denoiser.
        processing: { transcribe: true, denoise: true, classes: { denoise: await denoiseClassForOrg(org.orgId) } },
    });
    if (!registered.ok) {
        // An earlier attempt may have registered it and died before saying so.
        const existing = registered.status === 409 ? await getRemotePost(null, written.data.uri) : null;
        if (!existing?.ok || existing.data.cid !== written.data.cid) {
            return {
                ok: false,
                message: registered.kind === 'xrpc' ? registered.message : 'Antiphony registerPost failed',
            };
        }
    }

    await recordOrgRemoteReply({
        postId: payload.rkey,
        orgId: org.orgId,
        promptPostId: item.promptPostId,
        groupDid: org.groupDid,
        spaceUri,
        remoteUri: written.data.uri,
        remoteCid: written.data.cid,
        authorUid: payload.authorUid,
        ...(payload.authorDid ? { authorDid: payload.authorDid } : {}),
    });

    if (!(await finishOrgGroupWrite(item.id, 'reply'))) {
        // Deleted while it was being written. This run holds the row's lease, so
        // it is the one that has to undo what it just did.
        const current = await getOrgGroupWrite(item.id);
        return current?.kind === 'delete_reply' ? removeQueuedReply(org, current) : { ok: true };
    }

    // After the row is gone, so a repeat of the steps above can't count it twice.
    const prompt = await getOrgPromptOwnership(item.promptPostId);
    if (prompt) {
        await runReplyFollowUps({
            postId: payload.rkey,
            promptPostId: item.promptPostId,
            promptUri: prompt.remoteUri ?? item.promptPostId,
            promptAuthorUid: prompt.authorUid,
            authorUid: payload.authorUid,
        });
    }
    return { ok: true };
}

async function removeQueuedReply(org: OrgSession, item: OrgGroupQueuedWrite): Promise<StepResult> {
    const parsed = QueuedReplyRemovalPayloadSchema.safeParse(item.payload);
    if (!parsed.success) return { ok: false, message: 'Invalid queued removal payload' };
    const { rkey, groupDid, spaceUri } = parsed.data;
    if (groupDid !== org.groupDid) {
        return { ok: false, message: `This reply is on group ${groupDid}, which is no longer linked` };
    }

    // Usually done already by whoever queued this; not when the reply was
    // deleted while the queue was writing it.
    const uri = spaceRecordUri(
        groupDid,
        { type: VOX_POP_REPLY_SPACE_TYPE, skey: item.promptPostId },
        groupDid,
        ANTIPHONY_POST_COLLECTION,
        rkey,
    );
    const unregistered = await unregisterRemotePost(null, uri);
    if (!unregistered.ok && !isRemotePostAbsent(unregistered)) {
        return {
            ok: false,
            message: unregistered.kind === 'xrpc' ? unregistered.message : 'Antiphony unregisterPost failed',
        };
    }

    const removed = await deleteGroupReplyRecord({ ...org, spaceUri, rkey });
    if (!removed.ok) return hostFailure(removed);

    await deleteOrgRemoteReply(rkey);
    await deletePostAppState([rkey]);
    await finishOrgGroupWrite(item.id, 'delete_reply');
    return { ok: true };
}

/** An `unregisterPost` failure that means there was nothing to unregister. */
export function isRemotePostAbsent(res: { kind: string; status: number; error?: string }): boolean {
    return res.kind === 'xrpc' && (res.status === 404 || res.error === 'RemotePostNotFound');
}

async function openOrgSession(orgId: string, options: GroupOAuthClientOptions): Promise<OrgSession | null> {
    const group = await getOrgGroup(orgId);
    if (!group || group.sessionStatus !== 'active') return null;
    const session = await restoreGroupSession(group.groupDid, options);
    if (session) return { session, orgId, groupDid: group.groupDid };
    // Refused for good, not just unreachable: tell the org's admins, or the
    // sweep would retry a dead session every hour and nobody would know.
    if (!(await hasStoredGroupSession(group.groupDid))) {
        await updateOrgGroupSessionStatus(orgId, 'revoked', {
            sessionError: 'Group OAuth session is missing or expired. An org admin must re-authorize.',
        });
    }
    return null;
}

/** Claim one row and do its work. Null when another run has it. */
async function processRow(org: OrgSession, id: string): Promise<StepResult | null> {
    const item = await claimOrgGroupWrite(id);
    if (!item) return null;
    let result: StepResult;
    try {
        result = item.kind === 'reply' ? await writeQueuedReply(org, item) : await removeQueuedReply(org, item);
    } catch (err) {
        result = { ok: false, message: err instanceof Error ? err.message : 'Unexpected error' };
    }
    if (!result.ok) {
        logger.warn({ orgId: org.orgId, id, kind: item.kind, reason: result.message }, '[group-queue] attempt failed');
        await markOrgGroupWriteAttempt(id, result.message);
    }
    return result;
}

/**
 * Try one queued row now, for a caller that just queued it. Never throws: the
 * row is stored, so the hourly sweep has it if this doesn't work.
 */
export async function tryQueuedGroupWrite(
    orgId: string,
    id: string,
    options: GroupOAuthClientOptions = {},
): Promise<boolean> {
    try {
        const org = await openOrgSession(orgId, options);
        return org ? ((await processRow(org, id))?.ok ?? false) : false;
    } catch (err) {
        logger.warn({ err, orgId, id }, '[group-queue] immediate attempt failed; the sweep will retry');
        return false;
    }
}

export async function drainOrgGroupWriteQueue(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<DrainQueueResult> {
    let drained = 0;
    let failed = 0;
    const org = await openOrgSession(orgId, options);
    if (org) {
        for (const { id } of await listOrgGroupWrites(orgId, 50)) {
            const result = await processRow(org, id);
            if (!result) continue;
            if (result.ok) {
                drained++;
                continue;
            }
            failed++;
            if (result.stop) break;
        }
    }
    return { drained, failed, remaining: await countOrgGroupWrites(orgId) };
}

/** The hourly sweep: every org with queued rows and a working session. */
export async function drainAllOrgGroupWriteQueues(): Promise<{ orgs: number; drained: number; failed: number }> {
    const orgIds = await listOrgIdsWithGroupWrites();
    let drained = 0;
    let failed = 0;
    for (const orgId of orgIds) {
        try {
            const result = await drainOrgGroupWriteQueue(orgId);
            drained += result.drained;
            failed += result.failed;
        } catch (err) {
            // One org's unreachable host must not cost the others their turn.
            logger.warn({ err, orgId }, '[group-queue] drain failed');
        }
    }
    return { orgs: orgIds.length, drained, failed };
}
