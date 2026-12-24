import { isRemotePostAbsent } from './atmosphere-groups/queue.js';
import { deleteGroupReplySpace } from './atmosphere-groups/client.js';
import { disconnectOrgGroup, restoreGroupSession } from './atmosphere-groups/oauth.js';
import { unregisterRemotePost } from './antiphony-remote-posts.js';
import { logger } from './logger.js';
import {
    deleteOrgRemoteReply,
    deletePostAppState,
    getOrgGroup,
    listOrgPrompts,
    listOrgRemoteReplies,
    type OrgPromptPage,
} from './ports/bindings.js';

/**
 * Clear an org's group-hosted content before the org itself is deleted.
 *
 * Deleting the org's row takes our only record of its remote posts with it (a
 * cascade), and Antiphony keeps a pushed reply until it is told otherwise. So
 * this runs first, and the org is deleted only if it succeeds:
 *
 * 1. every prompt's reply space is deleted from the group host, replies and all;
 * 2. every reply, then every prompt, is unregistered from Antiphony;
 * 3. the stored group session is dropped.
 *
 * Each step can be repeated, so an owner retries a failed delete as it is. The
 * prompts themselves stay in the group's public repo: they belong to the group,
 * which outlives its link to us.
 *
 * An org whose group is already disconnected has no way left to reach the host.
 * Its replies are taken out of Antiphony, and the ones left on the host are
 * logged; that is also the way out for an owner whose host is gone for good.
 */

type TeardownResult = { ok: true } | { ok: false; status: 409 | 502; message: string };

export async function removeOrgGroupContent(orgId: string, options: { origin?: string } = {}): Promise<TeardownResult> {
    const group = await getOrgGroup(orgId);
    const prompts: OrgPromptPage['items'] = [];
    for (let cursor: string | undefined; ; ) {
        const page = await listOrgPrompts(orgId, 100, cursor);
        prompts.push(...page.items.filter((p) => p.remoteUri));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
    }
    const replies = await listOrgRemoteReplies(orgId);

    // From the replies as well as the prompts: the org's page prunes a prompt
    // Antiphony no longer has, and its replies outlive that row.
    const spaces = new Set<string>();
    if (group) {
        for (const p of prompts) if (p.replySpaceUri && p.groupDid === group.groupDid) spaces.add(p.replySpaceUri);
        for (const r of replies) if (r.groupDid === group.groupDid) spaces.add(r.spaceUri);
    }
    if (group && spaces.size > 0) {
        const needsReauth: TeardownResult = {
            ok: false,
            status: 409,
            message:
                "The organization's Atmosphere Group session needs re-authorization before its replies can be deleted. " +
                'Re-authorize the group, or disconnect it to leave them on the group host.',
        };
        const session =
            group.sessionStatus === 'active' ? await restoreGroupSession(group.groupDid, options).catch(() => null) : null;
        if (!session) return needsReauth;
        for (const spaceUri of spaces) {
            const deleted = await deleteGroupReplySpace({ session, orgId, spaceUri });
            if (deleted.ok) continue;
            logger.error({ orgId, spaceUri, reason: deleted.message }, '[org-teardown] reply space delete failed');
            if (deleted.sessionBroken) return needsReauth;
            return { ok: false, status: 502, message: "Couldn't delete the organization's replies from its group host" };
        }
    }

    const leftOnHost = replies.filter((r) => !spaces.has(r.spaceUri)).length;
    if (leftOnHost > 0) {
        logger.warn({ orgId, leftOnHost }, '[org-teardown] replies left on a group host that is no longer linked');
    }

    const unregister = async (uri: string): Promise<boolean> => {
        const res = await unregisterRemotePost(null, uri);
        if (res.ok || isRemotePostAbsent(res)) return true;
        logger.error({ orgId, uri, status: res.status }, '[org-teardown] unregisterPost failed');
        return false;
    };
    const unregisterFailed: TeardownResult = {
        ok: false,
        status: 502,
        message: "Couldn't remove the organization's audio from Antiphony",
    };
    for (const reply of replies) {
        if (!(await unregister(reply.remoteUri))) return unregisterFailed;
        await deletePostAppState([reply.postId]);
        await deleteOrgRemoteReply(reply.postId);
    }
    for (const prompt of prompts) {
        if (!(await unregister(prompt.remoteUri!))) return unregisterFailed;
    }

    if (group) await disconnectOrgGroup(orgId, options);
    return { ok: true };
}
