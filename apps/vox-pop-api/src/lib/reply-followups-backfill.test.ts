import { describe, expect, it } from 'vitest';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from './antiphony-post-view.js';
import { planOwnerBackfill } from './reply-followups-backfill.js';

const OWNER = 'owner-1';

/** A reply in a thread rooted at `root`, by `author`, at `at`. */
function reply(id: string, author: string, at: string, root = 'prompt-1'): AntiphonyPostView {
    const rootUri = `at://did:plc:abc/dev.antiphony.audio.post/${root}`;
    return AntiphonyPostViewSchema.parse({
        uri: `at://did:plc:abc/dev.antiphony.audio.post/${id}`,
        cid: 'bafy',
        kind: 'reply',
        authorId: author,
        record: {
            $type: 'dev.antiphony.audio.post',
            text: '',
            createdAt: at,
            reply: { root: { uri: rootUri, cid: 'bafyroot' }, parent: { uri: rootUri, cid: 'bafyroot' } },
        },
        viewer: {},
    });
}

describe('planOwnerBackfill', () => {
    it('rolls replies up per replier, with first and last dates', () => {
        const plan = planOwnerBackfill(OWNER, [
            reply('r3', 'alice', '2026-08-03T00:00:00.000Z'),
            reply('r1', 'alice', '2026-08-01T00:00:00.000Z'),
            reply('r2', 'bob', '2026-08-02T00:00:00.000Z'),
        ]);

        expect(plan.people).toEqual([
            {
                personUid: 'alice',
                totalReplies: 2,
                firstReplyAt: new Date('2026-08-01T00:00:00.000Z'),
                lastReplyAt: new Date('2026-08-03T00:00:00.000Z'),
            },
            {
                personUid: 'bob',
                totalReplies: 1,
                firstReplyAt: new Date('2026-08-02T00:00:00.000Z'),
                lastReplyAt: new Date('2026-08-02T00:00:00.000Z'),
            },
        ]);
    });

    it("counts the owner's own replies toward the prompt but not toward their audience", () => {
        const plan = planOwnerBackfill(OWNER, [
            reply('r1', 'alice', '2026-08-01T00:00:00.000Z'),
            reply('r2', OWNER, '2026-08-02T00:00:00.000Z'),
        ]);

        expect(plan.people.map((p) => p.personUid)).toEqual(['alice']);
        expect(plan.prompts).toEqual([
            { rootPostId: 'prompt-1', replyCount: 2, lastReplyAt: new Date('2026-08-02T00:00:00.000Z') },
        ]);
    });

    it('groups prompt counts by thread root and links every reply to its root', () => {
        const plan = planOwnerBackfill(OWNER, [
            reply('r1', 'alice', '2026-08-01T00:00:00.000Z', 'prompt-a'),
            reply('r2', 'bob', '2026-08-02T00:00:00.000Z', 'prompt-b'),
            reply('r3', 'bob', '2026-08-03T00:00:00.000Z', 'prompt-b'),
        ]);

        expect(plan.prompts.map((p) => [p.rootPostId, p.replyCount])).toEqual([
            ['prompt-a', 1],
            ['prompt-b', 2],
        ]);
        expect(plan.replies).toEqual([
            { postId: 'r1', rootPostId: 'prompt-a' },
            { postId: 'r2', rootPostId: 'prompt-b' },
            { postId: 'r3', rootPostId: 'prompt-b' },
        ]);
    });

    it('counts a post repeated across a page boundary once', () => {
        const r1 = reply('r1', 'alice', '2026-08-01T00:00:00.000Z');
        const plan = planOwnerBackfill(OWNER, [r1, r1]);
        expect(plan.people[0]!.totalReplies).toBe(1);
        expect(plan.prompts[0]!.replyCount).toBe(1);
        expect(plan.replies).toHaveLength(1);
    });

    it('skips, and says why, anything it cannot attribute', () => {
        const prompt = AntiphonyPostViewSchema.parse({ ...reply('p9', OWNER, '2026-08-01T00:00:00.000Z'), kind: 'prompt' });
        const rootless = reply('r8', 'alice', '2026-08-01T00:00:00.000Z');
        delete (rootless.record as { reply?: unknown }).reply;

        const plan = planOwnerBackfill(OWNER, [prompt, rootless]);

        expect(plan.skipped).toEqual([
            { postId: 'p9', reason: 'not a reply' },
            { postId: 'r8', reason: 'reply has no thread root' },
        ]);
        expect(plan.people).toEqual([]);
        expect(plan.prompts).toEqual([]);
        expect(plan.replies).toEqual([]);
    });
});
