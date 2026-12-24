import type { OAuthSession } from '@bbthorson/atproto-cf-auth/server';
import {
    drainOrgGroupWriteQueue,
    isRemotePostAbsent,
    queueGroupReplyRemoval,
    queuedReplyTarget,
    tryQueuedGroupWrite,
} from './atmosphere-groups/queue.js';
import {
    deleteGroupPromptRecord,
    deleteGroupReplySpace,
    replySpaceUriForGroup,
    type GroupHostResult,
} from './atmosphere-groups/client.js';
import { disconnectOrgGroup, restoreGroupSession } from './atmosphere-groups/oauth.js';
import { unregisterRemotePost } from './antiphony-remote-posts.js';
import { postIdFromUri } from './antiphony-post-view.js';
import { logger } from './logger.js';
import {
    countOrgGroupWritesByKind,
    deleteOrgPrompts,
    deleteOrgRemoteReply,
    deletePostAppState,
    forgetReplyCounters,
    getOrgGroup,
    getOrgPromptOwnership,
    listOrgPrompts,
    listOrgRemoteReplies,
    listQueuedOrgRepliesByPrompt,
    setPromptStatus,
    type OrgPromptPage,
} from './ports/bindings.js';

/**
 * Taking an org's content off its group host: one prompt, everything before the
 * org is deleted, or the link itself.
 *
 * Our rows are the only record of what is on the host, and Antiphony keeps a
 * pushed reply until it is told otherwise. So the host and Antiphony go first
 * and the rows last, every step can be repeated, and a failed call is retried
 * as it is.
 */

type TeardownFailure = { ok: false; status: 409 | 502; message: string };
type TeardownResult = { ok: true } | TeardownFailure;
interface TeardownOptions {
    origin?: string;
}

const needsReauth = (what: string, wayOut = ''): TeardownFailure => ({
    ok: false,
    status: 409,
    message: `The organization's Atmosphere Group session needs re-authorization before ${what} can be deleted.${wayOut}`,
});
const antiphonyFailed: TeardownFailure = {
    ok: false,
    status: 502,
    message: "Couldn't remove the audio from Antiphony; try again",
};

async function openSession(
    group: Awaited<ReturnType<typeof getOrgGroup>>,
    options: TeardownOptions,
): Promise<OAuthSession | null> {
    if (group?.sessionStatus !== 'active') return null;
    return restoreGroupSession(group.groupDid, options).catch(() => null);
}

function hostFailure(res: Exclude<GroupHostResult<unknown>, { ok: true }>, reauth: TeardownFailure): TeardownFailure {
    logger.error({ status: res.status, reason: res.message }, '[org-teardown] group host delete failed');
    return res.sessionBroken
        ? reauth
        : { ok: false, status: 502, message: "Couldn't delete from the organization's group host; try again" };
}

async function unregister(uri: string): Promise<boolean> {
    const res = await unregisterRemotePost(null, uri);
    if (res.ok || isRemotePostAbsent(res)) return true;
    logger.error({ uri, status: res.status }, '[org-teardown] unregisterPost failed');
    return false;
}

/**
 * Clear an org's group-hosted content before the org itself is deleted: the
 * reply spaces, replies and all; then every registration with Antiphony; then
 * the stored group session.
 *
 * The prompts stay in the group's public repo unless `deletePrompts` says
 * otherwise: they belong to the group, which outlives its link to us.
 *
 * An org whose group is already disconnected has no way left to reach the host.
 * Its replies are taken out of Antiphony, and the ones left on the host are
 * logged; that is also the way out for an owner whose host is gone for good.
 */
export async function removeOrgGroupContent(
    orgId: string,
    options: TeardownOptions & { deletePrompts?: boolean } = {},
): Promise<TeardownResult> {
    const { deletePrompts = false, ...sessionOptions } = options;
    const group = await getOrgGroup(orgId);
    const prompts: OrgPromptPage['items'] = [];
    for (let cursor: string | undefined; ; ) {
        const page = await listOrgPrompts(orgId, 100, cursor);
        prompts.push(...page.items.filter((p) => p.remoteUri));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
    }
    const replies = await listOrgRemoteReplies(orgId);

    if (deletePrompts && prompts.some((p) => p.groupDid !== group?.groupDid)) {
        return {
            ok: false,
            status: 409,
            message:
                "Some of the organization's prompts are on an Atmosphere Group that is no longer linked, so they can't be deleted. " +
                'Link that group again, or delete the organization and leave them public.',
        };
    }

    // From the replies as well as the prompts: the org's page prunes a prompt
    // Antiphony no longer has, and its replies outlive that row.
    const spaces = new Set<string>();
    if (group) {
        for (const p of prompts) if (p.replySpaceUri && p.groupDid === group.groupDid) spaces.add(p.replySpaceUri);
        for (const r of replies) if (r.groupDid === group.groupDid) spaces.add(r.spaceUri);
    }
    const hostPrompts = deletePrompts ? prompts : [];
    if (group && (spaces.size > 0 || hostPrompts.length > 0)) {
        const reauth = needsReauth('its content', ' Re-authorize the group, or disconnect it to leave the content on the host.');
        const session = await openSession(group, sessionOptions);
        if (!session) return reauth;
        for (const spaceUri of spaces) {
            const deleted = await deleteGroupReplySpace({ session, orgId, spaceUri });
            if (!deleted.ok) return hostFailure(deleted, reauth);
        }
        for (const { remoteUri } of hostPrompts) {
            const deleted = await deleteGroupPromptRecord({
                session,
                orgId,
                groupDid: group.groupDid,
                rkey: postIdFromUri(remoteUri!),
            });
            if (!deleted.ok) return hostFailure(deleted, reauth);
        }
    }

    const leftOnHost = replies.filter((r) => !spaces.has(r.spaceUri)).length;
    if (leftOnHost > 0) {
        logger.warn({ orgId, leftOnHost }, '[org-teardown] replies left on a group host that is no longer linked');
    }

    for (const reply of replies) {
        if (!(await unregister(reply.remoteUri))) return antiphonyFailed;
        await deletePostAppState([reply.postId]);
        await deleteOrgRemoteReply(reply.postId);
    }
    for (const prompt of prompts) {
        if (!(await unregister(prompt.remoteUri!))) return antiphonyFailed;
    }

    if (group) await disconnectOrgGroup(orgId, sessionOptions);
    return { ok: true };
}

/**
 * Delete one prompt from the group host, with every reply to it.
 *
 * It is archived first, which closes it to new replies while this runs. If a
 * step fails it stays archived, and calling again finishes the job. The
 * prompt's own record goes last: once that is gone Antiphony may drop the
 * prompt by itself, and the org's list then prunes the row we'd need to retry.
 */
export async function deleteOrgGroupPrompt(
    orgId: string,
    postId: string,
    options: TeardownOptions = {},
): Promise<TeardownResult> {
    const prompt = await getOrgPromptOwnership(postId);
    const groupDid = prompt?.groupDid;
    if (!prompt?.remoteUri || !groupDid || prompt.orgId !== orgId) {
        throw new Error('deleteOrgGroupPrompt is for a prompt on the org\'s group host');
    }
    const group = await getOrgGroup(orgId);
    if (group?.groupDid !== groupDid) {
        return { ok: false, status: 409, message: "This prompt's Atmosphere Group is no longer linked, so it can't be deleted" };
    }
    const reauth = needsReauth('this prompt');
    const session = await openSession(group, options);
    if (!session) return reauth;

    await setPromptStatus(postId, 'archived');

    // Removals, not plain deletes: a run may be writing one of these right now,
    // and this is what makes it undo that.
    const spaceUri = prompt.replySpaceUri ?? replySpaceUriForGroup(groupDid, postId);
    for (const queued of await listQueuedOrgRepliesByPrompt(postId)) {
        const target = queuedReplyTarget(queued);
        await queueGroupReplyRemoval({
            postId: queued.id,
            orgId,
            promptPostId: postId,
            groupDid: target?.groupDid ?? groupDid,
            spaceUri,
        });
        await tryQueuedGroupWrite(orgId, queued.id, options);
    }

    const spaceDeleted = await deleteGroupReplySpace({ session, orgId, spaceUri });
    if (!spaceDeleted.ok) return hostFailure(spaceDeleted, reauth);

    for (const reply of (await listOrgRemoteReplies(orgId)).filter((r) => r.promptPostId === postId)) {
        if (!(await unregister(reply.remoteUri))) return antiphonyFailed;
        await deletePostAppState([reply.postId]);
        await deleteOrgRemoteReply(reply.postId);
        await forgetReplyCounters({ rootPostId: postId, ownerUid: prompt.authorUid, replierUid: reply.authorUid }).catch(
            (err: unknown) => logger.error({ err, postId }, '[org-teardown] counter update failed'),
        );
    }

    const recordDeleted = await deleteGroupPromptRecord({ session, orgId, groupDid, rkey: postIdFromUri(prompt.remoteUri) });
    if (!recordDeleted.ok) return hostFailure(recordDeleted, reauth);
    if (!(await unregister(prompt.remoteUri))) return antiphonyFailed;

    await deletePostAppState([postId]);
    await deleteOrgPrompts([postId]);
    return { ok: true };
}

type DisconnectResult =
    | { ok: true }
    | { ok: false; reason: 'not_linked' }
    | { ok: false; reason: 'writes_pending'; replies: number; removals: number };

/**
 * Unlink the group for its owner. The queue can only be worked while the group
 * is linked, so unlinking strands what is in it: deleted replies stay on the
 * host, and waiting ones are never published. Try to finish it, and refuse if
 * that isn't enough, unless the owner accepts it with `force` (a host that is
 * gone for good would otherwise hold the org to it). Forced or not, the rows are
 * kept, and finish if the same group is linked again.
 */
export async function disconnectOrgGroupByOwner(
    orgId: string,
    options: TeardownOptions & { force?: boolean } = {},
): Promise<DisconnectResult> {
    const { force = false, ...sessionOptions } = options;
    if (!(await getOrgGroup(orgId))) return { ok: false, reason: 'not_linked' };

    let pending = await countOrgGroupWritesByKind(orgId);
    if (pending.replies + pending.removals > 0) {
        await drainOrgGroupWriteQueue(orgId, sessionOptions).catch((err: unknown) =>
            logger.warn({ err, orgId }, '[org-teardown] drain before disconnect failed'),
        );
        pending = await countOrgGroupWritesByKind(orgId);
    }
    if (pending.replies + pending.removals > 0) {
        if (!force) return { ok: false, reason: 'writes_pending', ...pending };
        logger.warn({ orgId, ...pending }, '[org-teardown] disconnected with writes still queued');
    }
    await disconnectOrgGroup(orgId, sessionOptions);
    return { ok: true };
}
