import { notifyNewReply } from '../adapters/outbound/push/reply-notifications.js';
import { enqueueReplyEnrichment } from './enrichment-queue.js';
import { logger } from './logger.js';
import {
    getOrgPromptOwnership,
    incrementPromptReplyCount,
    listOrgPromptFollowers,
    loadUserProfile,
    recordOrgPersonReply,
    recordPersonReply,
    setReplyRootPostId,
} from './ports/bindings.js';

/**
 * What happens once a reply exists: notifications, scoring, and the counters.
 *
 * One list for every way a reply comes into being: written straight away
 * (`reply-creation.ts`), or later from the group write queue
 * (`atmosphere-groups/queue.ts`). When the queue kept its own shorter list,
 * replies that went through it notified nobody and were never scored.
 *
 * A reply's parent is always the prompt (replies to replies are refused), so
 * the parent's author is both who to notify and whose audience this counts for.
 */

interface ReplyFollowUpInput {
    postId: string;
    /** The prompt answered. */
    promptPostId: string;
    promptUri: string;
    /** Who recorded the prompt. */
    promptAuthorUid: string;
    /** Who recorded the reply. */
    authorUid: string;
    requestId?: string;
}

/**
 * Run them all. Best-effort and independent: each logs its own failure, one
 * failing doesn't stop the rest, and this never rejects. On a request path hand
 * it to `runAfterResponse`, so the Worker isn't torn down under it.
 */
export async function runReplyFollowUps(input: ReplyFollowUpInput): Promise<void> {
    const { postId, promptPostId, promptUri, promptAuthorUid, authorUid, requestId } = input;
    const step = (name: string, work: Promise<unknown>): Promise<unknown> =>
        work.catch((err) => {
            logger.error({ err, requestId, postId, promptPostId }, `[reply-follow-ups] ${name} failed`);
        });

    await Promise.all([
        step('notification', notifyPromptAuthor(promptAuthorUid, authorUid, postId)),
        // Followers of an org prompt hear about every reply in its thread
        // (`specs/organizations.md` § 3).
        step('follower notification', notifyFollowers(promptPostId, authorUid, promptAuthorUid, postId)),
        step('enrichment enqueue', enqueueReplyEnrichment({ postId, parentUri: promptUri, authorId: authorUid })),
        step('prompt-app-state increment', incrementPromptReplyCount(promptPostId)),
        // Tie the reply's enrichment row to its prompt, so the prompt's `analytics`
        // rollup (avg engagement, sentiment) can group by it. A miss is repaired by
        // `scripts/backfill-reply-roots.ts`.
        step('reply root write', setReplyRootPostId(postId, promptPostId)),
        // People projection (F5): the audience rollup, at the one place every
        // reply passes through exactly once.
        step('people projection', recordAudienceReply(promptPostId, promptAuthorUid, authorUid)),
    ]);
}

/**
 * Count the reply toward the audience of whoever recorded the prompt. Answering
 * your own prompt does not make you a member of your own audience.
 */
async function recordAudienceReply(promptPostId: string, ownerUid: string, authorUid: string): Promise<void> {
    if (!ownerUid || ownerUid === authorUid) return;

    const at = new Date();
    await recordPersonReply({ ownerUid, personUid: authorUid, at });

    // An org's prompt also counts toward the org's shared audience
    // (`specs/organizations.md` § 6, phase 3), with the recorder kept in the
    // per-member breakdown. The personal row above stays: the recorder's own
    // People list and inbox still receive the reply (§ 3: the inbox is theirs,
    // hearing is the org's). Replying as another member of the same org is not
    // skipped — only answering your own prompt is.
    const org = await getOrgPromptOwnership(promptPostId);
    if (org) {
        await recordOrgPersonReply({ orgId: org.orgId, personUid: authorUid, memberUid: ownerUid, at });
    }
}

function inboxBaseUrl(): string {
    return (process.env.APP_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');
}

async function senderLabel(authorUid: string): Promise<string> {
    const profile = await loadUserProfile(authorUid);
    return profile?.handle || profile?.displayName || 'Someone';
}

/**
 * Notify the followers of an org prompt, other than the replier and whoever is
 * notified as the prompt's author. Followers who have left the org are already
 * filtered out by `listOrgPromptFollowers`. One profile read for the sender,
 * shared by every follower.
 */
async function notifyFollowers(
    promptPostId: string,
    authorUid: string,
    promptAuthorUid: string,
    postId: string,
): Promise<void> {
    const org = await getOrgPromptOwnership(promptPostId);
    if (!org) return;
    const followers = (await listOrgPromptFollowers(promptPostId)).filter(
        (uid) => uid !== authorUid && uid !== promptAuthorUid,
    );
    if (followers.length === 0) return;

    const authorLabel = await senderLabel(authorUid);
    const clickUrl = `${inboxBaseUrl()}/dashboard?org=${encodeURIComponent(org.orgId)}`;

    // Each follower independently: one failed send must not cost the rest theirs.
    const results = await Promise.allSettled(
        followers.map((uid) => notifyNewReply(uid, { authorLabel, clickUrl, postId, reason: 'follower' })),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) {
        logger.warn({ postId, failed, total: followers.length }, '[reply-follow-ups] some follower notifications failed');
    }
}

async function notifyPromptAuthor(recipientUid: string, authorUid: string, postId: string): Promise<void> {
    if (!recipientUid || recipientUid === authorUid) return;
    // Deep-linking to the specific reply awaits the inbox FE rework (F5) —
    // the dashboard root is the one stable, real route today.
    await notifyNewReply(recipientUid, {
        authorLabel: await senderLabel(authorUid),
        clickUrl: `${inboxBaseUrl()}/`,
        postId,
    });
}
