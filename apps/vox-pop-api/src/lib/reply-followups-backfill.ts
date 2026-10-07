import type { AntiphonyPostView } from './antiphony-post-view.js';
import { postIdFromUri } from './antiphony-post-view.js';

/**
 * Rebuild what `createReplyOrchestrated`'s best-effort follow-ups should have
 * written, from Antiphony's record of the replies themselves.
 *
 * Until #1041 those follow-ups were floating promises, and on a Worker a
 * floating promise can be torn down once the response is sent. So for replies
 * created before 2026-10-06 15:47 UTC any of them could be missing:
 *
 *   - the `people` rollup        → the replier is missing from Relationships
 *   - `prompt_app_state` counter → the prompt's reply count reads low
 *   - `reply_enrichments.root_post_id` → prompt analytics skip the reply
 *   - the `aiStatus: 'pending'` mark  → the sweep never finds it to score
 *
 * This file is the pure half: given one owner's replies (Antiphony's
 * `rootAuthor=<owner>` feed — every reply in a thread the owner's prompt
 * started), compute what each of those should hold. The writes live in
 * `adapters/outbound/postgres/reply-followups-backfill.ts` and are all
 * raise-only, so the plan can be applied over live data without lowering a
 * value a newer reply already moved.
 *
 * The attribution rules are `reply-creation.ts`'s, restated:
 *   - a reply counts toward the person rollup of its thread ROOT's author,
 *     except the owner's own replies (you are not in your own audience);
 *   - every reply, the owner's included, counts toward the root's reply count.
 */

export interface PersonRollupPlan {
    personUid: string;
    totalReplies: number;
    firstReplyAt: Date;
    lastReplyAt: Date;
}

export interface PromptCountPlan {
    rootPostId: string;
    replyCount: number;
    lastReplyAt: Date;
}

export interface ReplyMarkPlan {
    postId: string;
    rootPostId: string;
}

export interface OwnerBackfillPlan {
    ownerUid: string;
    people: PersonRollupPlan[];
    prompts: PromptCountPlan[];
    replies: ReplyMarkPlan[];
    /** Posts left out, with why — never guessed at. */
    skipped: { postId: string; reason: string }[];
}

export function planOwnerBackfill(ownerUid: string, posts: AntiphonyPostView[]): OwnerBackfillPlan {
    const people = new Map<string, PersonRollupPlan>();
    const prompts = new Map<string, PromptCountPlan>();
    const replies: ReplyMarkPlan[] = [];
    const skipped: OwnerBackfillPlan['skipped'] = [];
    const seen = new Set<string>();

    for (const post of posts) {
        const postId = postIdFromUri(post.uri);
        // A cursor boundary can repeat a post; counting it twice would inflate
        // every total it touches.
        if (seen.has(postId)) continue;
        seen.add(postId);

        if (post.kind !== 'reply') {
            skipped.push({ postId, reason: 'not a reply' });
            continue;
        }
        const rootUri = post.record.reply?.root?.uri;
        if (!rootUri) {
            skipped.push({ postId, reason: 'reply has no thread root' });
            continue;
        }
        const at = new Date(post.record.createdAt);
        if (Number.isNaN(at.getTime())) {
            skipped.push({ postId, reason: 'unreadable createdAt' });
            continue;
        }
        const rootPostId = postIdFromUri(rootUri);

        replies.push({ postId, rootPostId });

        const prompt = prompts.get(rootPostId);
        if (prompt) {
            prompt.replyCount++;
            if (at > prompt.lastReplyAt) prompt.lastReplyAt = at;
        } else {
            prompts.set(rootPostId, { rootPostId, replyCount: 1, lastReplyAt: at });
        }

        if (post.authorId === ownerUid) continue;
        const person = people.get(post.authorId);
        if (person) {
            person.totalReplies++;
            if (at < person.firstReplyAt) person.firstReplyAt = at;
            if (at > person.lastReplyAt) person.lastReplyAt = at;
        } else {
            people.set(post.authorId, {
                personUid: post.authorId,
                totalReplies: 1,
                firstReplyAt: at,
                lastReplyAt: at,
            });
        }
    }

    return {
        ownerUid,
        people: [...people.values()],
        prompts: [...prompts.values()],
        replies,
        skipped,
    };
}
