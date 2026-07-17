import { describe, it, expect, afterEach } from 'vitest';
import type { Context } from 'hono';
import { antiphonyStubEnabled, stubUpstream } from './antiphony-stub.js';

/**
 * Unit tests for the local-dev Antiphony stub. `stubUpstream` only touches
 * `c.req.url` (and only when `forwardQuery` is set), so a minimal fake Context
 * suffices — no Hono app needed.
 */

process.env.LOG_LEVEL = 'silent';

const fakeCtx = (url = 'http://localhost:8091/x') => ({ req: { url } }) as unknown as Context;

interface StubPostView {
    uri: string;
    kind: 'prompt' | 'reply';
    authorId: string;
    record: { text: string; title?: string; reply?: unknown };
    viewer: { isAuthor: boolean; canReply: boolean; replyDisabledReason?: string };
}
interface Page {
    items: StubPostView[];
    nextCursor: string | null;
}
const lastSeg = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

/** Parse a stub response's JSON body and assert it's a success envelope. */
function okBody<T>(res: { status: number; bodyText: string }): T {
    expect(res.status).toBe(200);
    const parsed = JSON.parse(res.bodyText) as { success: boolean; data: T };
    expect(parsed.success).toBe(true);
    return parsed.data;
}

const DEV_USER = 'dev-test-user-001';
const JANE = 'seed-user-jane';

describe('antiphonyStubEnabled', () => {
    const original = process.env.VOXPOP_ANTIPHONY_STUB;
    afterEach(() => {
        if (original === undefined) delete process.env.VOXPOP_ANTIPHONY_STUB;
        else process.env.VOXPOP_ANTIPHONY_STUB = original;
    });

    it('is true only when the env flag is exactly "true"', () => {
        process.env.VOXPOP_ANTIPHONY_STUB = 'true';
        expect(antiphonyStubEnabled()).toBe(true);
        process.env.VOXPOP_ANTIPHONY_STUB = '1';
        expect(antiphonyStubEnabled()).toBe(false);
        delete process.env.VOXPOP_ANTIPHONY_STUB;
        expect(antiphonyStubEnabled()).toBe(false);
    });
});

describe('stubUpstream — reads', () => {
    it('feed (rootAuthor) returns the viewer\'s inbox replies, newest first', () => {
        const res = stubUpstream(fakeCtx(), 'GET', `/api/v1/posts?rootAuthor=${DEV_USER}&limit=50`, {
            actingActor: DEV_USER,
        });
        const data = okBody<Page>(res);
        expect(data.nextCursor).toBeNull();
        expect(data.items).toHaveLength(3);
        expect(data.items.every((p) => p.kind === 'reply')).toBe(true);
        // Newest first: seed-reply-3 (Jane, latest) leads.
        expect(data.items.map((p) => lastSeg(p.uri))).toEqual([
            'seed-reply-3',
            'seed-reply-2',
            'seed-reply-1',
        ]);
    });

    it('prompt list (kind=prompt) is scoped to the acting actor', () => {
        const mine = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts?kind=prompt&limit=20', { actingActor: DEV_USER }),
        );
        expect(mine.items).toHaveLength(3);
        expect(mine.items.every((p) => p.kind === 'prompt')).toBe(true);

        // Jane authored no prompts in the fixture.
        const janes = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts?kind=prompt&limit=20', { actingActor: JANE }),
        );
        expect(janes.items).toHaveLength(0);
    });

    it('respects the limit', () => {
        const data = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts?kind=prompt&limit=1', { actingActor: DEV_USER }),
        );
        expect(data.items).toHaveLength(1);
    });

    it('single post returns the post; unknown id 404s', () => {
        const data = okBody<StubPostView>(stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-audio', {}));
        expect(data.kind).toBe('prompt');
        expect(data.record.title).toContain('first-date');

        const missing = stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/does-not-exist', {});
        expect(missing.status).toBe(404);
        expect((JSON.parse(missing.bodyText) as { success: boolean }).success).toBe(false);
    });

    it('computes viewer.isAuthor from the acting actor', () => {
        const asOwner = okBody<StubPostView>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-replies', { actingActor: DEV_USER }),
        );
        expect(asOwner.viewer.isAuthor).toBe(true);

        const asOther = okBody<StubPostView>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-replies', { actingActor: JANE }),
        );
        expect(asOther.viewer.isAuthor).toBe(false);
        // A signed-in non-author may reply to a prompt.
        expect(asOther.viewer.canReply).toBe(true);
    });

    it('thread replies are parent-scoped, oldest first', () => {
        const data = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-replies/replies?limit=50', {
                actingActor: DEV_USER,
            }),
        );
        expect(data.items.map((p) => lastSeg(p.uri))).toEqual([
            'seed-reply-1',
            'seed-reply-2',
            'seed-reply-3',
        ]);
    });
});

describe('stubUpstream — writes', () => {
    it('creates a prompt and makes it immediately readable', () => {
        const created = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', title: 'A brand new prompt' },
            }),
        );
        expect(created.postId).toMatch(/^stub-prompt-/);

        const read = okBody<StubPostView>(
            stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${created.postId}`, { actingActor: JANE }),
        );
        expect(read.kind).toBe('prompt');
        expect(read.authorId).toBe(JANE);
        expect(read.record.title).toBe('A brand new prompt');
    });

    it('creates a reply threaded under its parent', () => {
        const rootUri = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;
        const created = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', reply: { root: { uri: rootUri }, parent: { uri: rootUri } } },
            }),
        );
        expect(created.postId).toMatch(/^stub-reply-/);

        // It now appears in the thread and in the owner's inbox feed.
        const thread = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-replies/replies', { actingActor: DEV_USER }),
        );
        expect(thread.items.some((p) => p.uri.endsWith(created.postId))).toBe(true);
    });

    it('audio upload returns a synthetic blob ref', () => {
        const data = okBody<{ blob: { $type: string; ref: { $link: string }; mimeType: string } }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/audio/upload', { actingActor: JANE }),
        );
        expect(data.blob.$type).toBe('blob');
        expect(data.blob.ref.$link).toBeTruthy();
        expect(data.blob.mimeType).toBe('audio/webm');
    });
});
