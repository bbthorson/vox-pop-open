import { z } from 'zod';
import { registerRemotePost } from '../antiphony-remote-posts.js';
import { logger } from '../logger.js';
import {
    countOrgGroupWrites,
    deleteOrgGroupWrite,
    getOrgGroup,
    incrementPromptReplyCount,
    listOrgGroupWrites,
    markOrgGroupWriteAttempt,
    recordOrgRemoteReply,
    setOrgPromptReplySpaceUri,
    setReplyRootPostId,
} from '../ports/bindings.js';
import { createGroupReplyRecord, ensureGroupReplySpace } from './client.js';
import { restoreGroupSession, type GroupOAuthClientOptions } from './oauth.js';
import { denoiseClassForOrg } from '../denoise-class.js';

/**
 * Durable retry queue drain for org group replies written while the group
 * session was broken (`needs_reauth` / `revoked`) or temporarily unavailable.
 *
 * Triggered automatically after an admin re-authorizes the group session
 * (`finishGroupOAuthSignIn`) or verifies it (`verifyOrgGroupSession`).
 */

export const QueuedGroupReplyPayloadSchema = z.object({
    rkey: z.string().min(1),
    authorUid: z.string().min(1),
    authorDid: z.string().optional(),
    parentPostId: z.string().min(1),
    spaceUri: z.string().min(1),
    record: z.record(z.string(), z.unknown()),
    idempotencyKey: z.string().optional(),
});

export type QueuedGroupReplyPayload = z.infer<typeof QueuedGroupReplyPayloadSchema>;

export interface DrainQueueResult {
    drained: number;
    failed: number;
    remaining: number;
}

export async function drainOrgGroupWriteQueue(
    orgId: string,
    options: GroupOAuthClientOptions = {},
): Promise<DrainQueueResult> {
    const group = await getOrgGroup(orgId);
    if (!group || group.sessionStatus !== 'active') {
        return { drained: 0, failed: 0, remaining: await countOrgGroupWrites(orgId) };
    }

    const session = await restoreGroupSession(group.groupDid, options);
    if (!session) {
        return { drained: 0, failed: 0, remaining: await countOrgGroupWrites(orgId) };
    }

    const items = await listOrgGroupWrites(orgId, 50);
    let drained = 0;
    let failed = 0;
    // Queued org replies: the org pays, so its plan picks the denoiser. Read
    // once per drain rather than per item.
    const denoise = await denoiseClassForOrg(orgId);

    for (const item of items) {
        const parsed = QueuedGroupReplyPayloadSchema.safeParse(item.payload);
        if (!parsed.success) {
            failed++;
            await markOrgGroupWriteAttempt(item.id, 'Invalid queued reply payload');
            continue;
        }
        const payload = parsed.data;

        // Ensure the reply space exists before writing into it.
        const ensured = await ensureGroupReplySpace({
            session,
            orgId,
            groupDid: group.groupDid,
            promptRkey: item.promptPostId,
        });
        if (!ensured.ok) {
            failed++;
            await markOrgGroupWriteAttempt(item.id, ensured.message);
            if (ensured.sessionBroken) break;
            continue;
        }
        const spaceUri = ensured.data.spaceUri;
        await setOrgPromptReplySpaceUri(item.promptPostId, spaceUri).catch(() => undefined);

        const created = await createGroupReplyRecord({
            session,
            orgId,
            groupDid: group.groupDid,
            spaceUri,
            rkey: payload.rkey,
            record: payload.record,
        });
        if (!created.ok) {
            failed++;
            await markOrgGroupWriteAttempt(item.id, created.message);
            if (created.sessionBroken) break;
            continue;
        }

        const registered = await registerRemotePost(
            null,
            {
                uri: created.data.uri,
                cid: created.data.cid,
                record: payload.record,
                bytesFrom: 'upload',
                processing: { transcribe: true, denoise: true, classes: { denoise } },
            },
            payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : undefined,
        );
        if (!registered.ok) {
            const errMsg = registered.kind === 'xrpc' ? registered.message : 'Antiphony registerPost failed';
            failed++;
            await markOrgGroupWriteAttempt(item.id, errMsg);
            continue;
        }

        await recordOrgRemoteReply({
            postId: payload.rkey,
            orgId,
            promptPostId: item.promptPostId,
            groupDid: group.groupDid,
            spaceUri,
            remoteUri: created.data.uri,
            remoteCid: created.data.cid,
            authorUid: payload.authorUid,
            ...(payload.authorDid ? { authorDid: payload.authorDid } : {}),
        });

        await incrementPromptReplyCount(item.promptPostId).catch((err) => {
            logger.warn({ err, orgId, promptPostId: item.promptPostId }, '[group-queue] incrementPromptReplyCount failed');
        });
        await setReplyRootPostId(payload.rkey, item.promptPostId).catch((err) => {
            logger.warn({ err, orgId, rkey: payload.rkey }, '[group-queue] setReplyRootPostId failed');
        });

        await deleteOrgGroupWrite(item.id);
        drained++;
    }

    return {
        drained,
        failed,
        remaining: await countOrgGroupWrites(orgId),
    };
}
