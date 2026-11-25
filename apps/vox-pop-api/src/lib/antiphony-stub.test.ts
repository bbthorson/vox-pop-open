import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import { TenantStatsSchema } from 'shared/types/stats';
import { antiphonyStubEnabled, resetAntiphonyStub, stubUpstream } from './antiphony-stub.js';

/**
 * Unit tests for the local-dev Antiphony stub. `stubUpstream` only touches
 * `c.req.url` (and only when `forwardQuery` is set), so a minimal fake Context
 * suffices — no Hono app needed.
 */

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
    it('is true only when the env flag is exactly "true"', () => {
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
        expect(antiphonyStubEnabled()).toBe(true);
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', '1');
        expect(antiphonyStubEnabled()).toBe(false);
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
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

        // Jane's two (the Relationships drill-in fixture), and none of DEV_USER's.
        const janes = okBody<Page>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts?kind=prompt&limit=20', { actingActor: JANE }),
        );
        expect(janes.items).toHaveLength(2);
        expect(janes.items.every((p) => p.authorId === JANE)).toBe(true);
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

    it('transcribes a prompt that asks at create, into timed segments across its duration', () => {
        const { postId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', title: 'Captioned', embed: { durationMs: 9000 }, processing: { transcribe: true } },
            }),
        );
        const read = okBody<{
            embed?: { processing?: { transcribe?: string }; transcript?: { segments: { startMs: number; endMs: number }[] } };
        }>(stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${postId}`, { actingActor: JANE }));

        expect(read.embed?.processing?.transcribe).toBe('ready');
        const segments = read.embed?.transcript?.segments ?? [];
        expect(segments.length).toBeGreaterThan(1);
        expect(segments[0].startMs).toBe(0);
        expect(segments.at(-1)?.endMs).toBe(9000);
    });

    it('does not transcribe a reply at create (local reply enrichment relies on there being none)', () => {
        const rootUri = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;
        const { postId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', reply: { root: { uri: rootUri }, parent: { uri: rootUri } }, processing: { transcribe: true } },
            }),
        );
        const read = okBody<{ embed?: { transcript?: unknown } }>(
            stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${postId}`, { actingActor: JANE }),
        );
        expect(read.embed?.transcript).toBeUndefined();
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

describe('stubUpstream — reply spaces', () => {
    const SPACE = { type: 'audio.voxpop.space.replies', skey: 'seed-prompt-replies' };
    const SPACE_PATH = `/api/v1/spaces/${SPACE.type}/${SPACE.skey}`;
    const ROOT_URI = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;
    const reply = { root: { uri: ROOT_URI }, parent: { uri: ROOT_URI } };

    interface Blob {
        blob: { ref: { $link: string } };
        space?: { type: string; skey: string };
    }

    beforeEach(() => resetAntiphonyStub());

    const upload = (space?: typeof SPACE) => {
        const formData = new FormData();
        formData.append('file', new Blob(['x']), 'reply.webm');
        if (space) {
            formData.append('spaceType', space.type);
            formData.append('skey', space.skey);
        }
        return stubUpstream(fakeCtx(), 'POST', '/api/v1/audio/upload', { actingActor: JANE, formData });
    };
    const embedOf = (b: Blob) => ({ $type: 'dev.antiphony.embed.audio', audio: { $type: 'blob', ...b.blob } });
    const putSpace = () =>
        stubUpstream(fakeCtx(), 'PUT', SPACE_PATH, {
            body: { readPolicy: 'managing-app', writePolicy: 'managing-app' },
        });

    it('creates a space with PUT, idempotently, and reads it back', () => {
        expect(stubUpstream(fakeCtx(), 'GET', SPACE_PATH, {}).status).toBe(404);
        const created = okBody<{ uri: string; readPolicy: string; writePolicy: string }>(putSpace());
        expect(created).toMatchObject({ readPolicy: 'managing-app', writePolicy: 'managing-app' });
        expect(created.uri).toMatch(/^at:space\/did:web:[^/]+\/audio\.voxpop\.space\.replies\/seed-prompt-replies$/);
        expect(okBody(putSpace())).toEqual(created);
        expect(okBody(stubUpstream(fakeCtx(), 'GET', SPACE_PATH, {}))).toEqual(created);
    });

    it('refuses an upload into a space that does not exist', () => {
        expect(upload(SPACE).status).toBe(404);
    });

    it('places a reply in the space, with a space URI and a signed playback URL', () => {
        putSpace();
        const blob = okBody<Blob>(upload(SPACE));
        expect(blob.space).toEqual(SPACE);

        const { postId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', reply, embed: embedOf(blob), space: SPACE },
            }),
        );
        const view = okBody<StubPostView & { embed: { url: string } }>(
            stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${postId}`, { actingActor: DEV_USER }),
        );
        expect(view.uri).toMatch(new RegExp(`^at:space/[^/]+/${SPACE.type}/${SPACE.skey}/`));
        expect(lastSeg(view.uri)).toBe(postId);
        const url = new URL(view.embed.url);
        expect(Number(url.searchParams.get('exp'))).toBeGreaterThan(Date.now() / 1000);
        expect(url.searchParams.get('sig')).toBeTruthy();
    });

    it('refuses public audio in a space, and spaced audio on a flat post', () => {
        putSpace();
        const publicBlob = okBody<Blob>(upload());
        const spacedBlob = okBody<Blob>(upload(SPACE));
        const create = (embed: unknown, space?: typeof SPACE) =>
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', reply, embed, ...(space ? { space } : {}) },
            });

        expect(create(embedOf(publicBlob), SPACE).status).toBe(400);
        expect(create(embedOf(spacedBlob)).status).toBe(400);
        expect(create(embedOf(publicBlob)).status).toBe(200);
    });

    it('refuses a space that does not exist on create', () => {
        const res = stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
            actingActor: JANE,
            body: { text: 'hi', reply, space: SPACE },
        });
        expect(res.status).toBe(404);
    });

    it("keeps a reply to a spaced reply in its parent's space", () => {
        putSpace();
        const { postId: parentId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: 'first', reply, space: SPACE },
            }),
        );
        const parentUri = okBody<StubPostView>(stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${parentId}`, {})).uri;
        const nested = { root: { uri: ROOT_URI }, parent: { uri: parentUri } };

        const { postId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: DEV_USER,
                body: { text: 'second', reply: nested },
            }),
        );
        const view = okBody<StubPostView>(stubUpstream(fakeCtx(), 'GET', `/api/v1/posts/${postId}`, {}));
        expect(view.uri).toMatch(new RegExp(`^at:space/[^/]+/${SPACE.type}/${SPACE.skey}/`));

        const elsewhere = stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
            actingActor: DEV_USER,
            body: { text: 'third', reply: nested, space: { type: SPACE.type, skey: 'another-prompt' } },
        });
        expect(elsewhere.status).toBe(400);
    });

    it('serves fixture replies (from before reply spaces) flat and unsigned', () => {
        const view = okBody<StubPostView & { embed: { url: string } }>(
            stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-reply-1', {}),
        );
        expect(view.uri).not.toContain('/space/');
        expect(new URL(view.embed.url).searchParams.has('sig')).toBe(false);
    });
});

describe('stubUpstream — deletion (contract 0.10.0)', () => {
    const SPACE = { type: 'audio.voxpop.space.replies', skey: 'seed-prompt-replies' };
    const SPACE_PATH = `/api/v1/spaces/${SPACE.type}/${SPACE.skey}`;

    beforeEach(() => resetAntiphonyStub());

    /** A reply to seed-prompt-replies by `actingActor`, with `did` asserted when given. */
    const replyAs = (actingActor: string, did?: string) => {
        const root = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;
        return okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor,
                ...(did ? { actingActorDid: did } : {}),
                body: { text: '', reply: { root: { uri: root }, parent: { uri: root } } },
            }),
        ).postId;
    };

    it('deletes a post, then reads it as 410 and answers a repeat with already-deleted', () => {
        const deleted = okBody<{ status: string; deleted: { postId: string }[] }>(
            stubUpstream(fakeCtx(), 'DELETE', '/api/v1/posts/seed-reply-3?replies=delete', {}),
        );
        expect(deleted).toMatchObject({ status: 'deleted', deleted: [{ postId: 'seed-reply-3' }] });

        const read = stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-reply-3', {});
        expect(read.status).toBe(410);
        expect(JSON.parse(read.bodyText)).toMatchObject({ error: { code: 'POST_DELETED' } });

        const again = okBody<{ status: string }>(
            stubUpstream(fakeCtx(), 'DELETE', '/api/v1/posts/seed-reply-3?replies=delete', {}),
        );
        expect(again.status).toBe('already-deleted');
    });

    it('erases an author with keep-with-did: replies with a DID stay, the rest go', () => {
        const withDid = replyAs(JANE, 'did:plc:jane');
        const withoutDid = replyAs('listener-no-did');

        const result = okBody<{ complete: boolean; deleted: { postId: string }[]; kept: { postId: string }[] }>(
            stubUpstream(fakeCtx(), 'POST', `/api/v1/authors/${DEV_USER}/erase`, { body: { replies: 'keep-with-did' } }),
        );

        expect(result.complete).toBe(true);
        expect(result.kept.map((p) => p.postId)).toEqual([withDid]);
        const deletedIds = result.deleted.map((p) => p.postId);
        expect(deletedIds).toEqual(expect.arrayContaining(['seed-prompt-replies', 'seed-reply-1', withoutDid]));
        expect(deletedIds).not.toContain(withDid);
        // The author's own posts only: Jane's prompts survive.
        expect(stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-jane-prompt-1', {}).status).toBe(200);
    });

    it('deletes only an empty space', () => {
        stubUpstream(fakeCtx(), 'PUT', SPACE_PATH, { body: {} });
        const root = `at://${DEV_USER}/dev.antiphony.audio.post/seed-prompt-replies`;
        const { postId } = okBody<{ postId: string }>(
            stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', {
                actingActor: JANE,
                body: { text: '', space: SPACE, reply: { root: { uri: root }, parent: { uri: root } } },
            }),
        );

        const occupied = stubUpstream(fakeCtx(), 'DELETE', SPACE_PATH, {});
        expect(occupied.status).toBe(409);
        expect(JSON.parse(occupied.bodyText)).toMatchObject({ error: { code: 'SPACE_NOT_EMPTY' } });

        okBody(stubUpstream(fakeCtx(), 'DELETE', `/api/v1/posts/${postId}`, {}));
        expect(okBody<{ deleted: boolean }>(stubUpstream(fakeCtx(), 'DELETE', SPACE_PATH, {}))).toEqual({ deleted: true });
        expect(okBody<{ deleted: boolean }>(stubUpstream(fakeCtx(), 'DELETE', SPACE_PATH, {}))).toEqual({ deleted: false });
    });
});

describe('stubUpstream — XRPC', () => {
    const STATS_PATH = `/xrpc/${XRPC_NSID.GetStats}`;

    beforeEach(() => resetAntiphonyStub());

    const stats = () => {
        const res = stubUpstream(fakeCtx(), 'GET', STATS_PATH, {});
        expect(res.status).toBe(200);
        // The bare body, as XRPC answers: it must parse as the upstream type
        // with no envelope around it.
        return TenantStatsSchema.parse(JSON.parse(res.bodyText));
    };

    it('answers getStats from its own fixture, with nothing remote and nothing recent', () => {
        expect(stats()).toMatchObject({
            posts: {
                totals: { posts: 8, prompts: 5, replies: 3 },
                windows: { last24h: { posts: 0 }, last7d: { posts: 0 } },
            },
            remotePosts: { totals: { posts: 0, prompts: 0, replies: 0 } },
        });
    });

    it('keeps getStats consistent with what it serves: created posts count, deleted ones do not', () => {
        okBody(stubUpstream(fakeCtx(), 'POST', '/api/v1/posts', { actingActor: DEV_USER, body: { text: '', title: 'New' } }));
        okBody(stubUpstream(fakeCtx(), 'DELETE', '/api/v1/posts/seed-reply-1', {}));

        const { posts } = stats();
        expect(posts.totals).toEqual({ posts: 8, prompts: 6, replies: 2 });
        // The new prompt is today's.
        expect(posts.windows.last24h).toEqual({ posts: 1, prompts: 1, replies: 0 });
        expect(posts.windows.last7d).toEqual({ posts: 1, prompts: 1, replies: 0 });
    });

    it('refuses a POST to a query, in XRPC shape', () => {
        const res = stubUpstream(fakeCtx(), 'POST', STATS_PATH, { body: {} });
        expect(res.status).toBe(400);
        expect(JSON.parse(res.bodyText)).toMatchObject({ error: 'InvalidRequest' });
    });

    describe('reprocessPost', () => {
        const REPROCESS = `/xrpc/${XRPC_NSID.ReprocessPost}`;
        const reprocess = (actingActor: string | undefined, body: unknown, method: 'POST' | 'GET' = 'POST') =>
            stubUpstream(fakeCtx(), method, REPROCESS, { actingActor, body });
        const transcribeOf = (res: { bodyText: string }) =>
            (JSON.parse(res.bodyText) as { embed?: { processing?: { transcribe?: string } } }).embed?.processing?.transcribe;

        it('settles transcribe to ready for the author and answers with the post view', () => {
            const res = reprocess(DEV_USER, { id: 'seed-prompt-replies', processing: { transcribe: true } });
            expect(res.status).toBe(200);
            expect(transcribeOf(res)).toBe('ready');
            expect(JSON.parse(res.bodyText)).not.toHaveProperty('success');
            // And the REST read agrees afterwards.
            const read = okBody<{ embed?: { processing?: { transcribe?: string } } }>(
                stubUpstream(fakeCtx(), 'GET', '/api/v1/posts/seed-prompt-replies', { actingActor: DEV_USER }),
            );
            expect(read.embed?.processing?.transcribe).toBe('ready');
        });

        it('refuses anyone but the author with Forbidden', () => {
            const res = reprocess(JANE, { id: 'seed-prompt-replies', processing: { transcribe: true } });
            expect(res.status).toBe(403);
            expect(JSON.parse(res.bodyText)).toMatchObject({ error: 'Forbidden' });
        });

        it('answers RecordNotFound for an unknown id and InvalidRequest for a malformed input', () => {
            const missing = reprocess(DEV_USER, { id: 'nope', processing: { transcribe: true } });
            expect(missing.status).toBe(404);
            expect(JSON.parse(missing.bodyText)).toMatchObject({ error: 'RecordNotFound' });
            const bad = reprocess(DEV_USER, {});
            expect(bad.status).toBe(400);
            expect(JSON.parse(bad.bodyText)).toMatchObject({ error: 'InvalidRequest' });
        });

        it('is a procedure: a GET is refused', () => {
            expect(reprocess(DEV_USER, undefined, 'GET').status).toBe(400);
        });
    });

    describe('createPost, uploadAudio, deletePost, and eraseAuthor', () => {
        it('uploads audio, creates a prompt, deletes it, and erases an author over XRPC', () => {
            const up = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.UploadAudio}`, {
                actingActor: DEV_USER,
                rawBody: { bytes: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), contentType: 'audio/webm' },
            });
            expect(up.status).toBe(200);
            const uploaded = JSON.parse(up.bodyText) as { blob: { ref: { $link: string } } };
            expect(uploaded.blob.ref.$link).toMatch(/^stub-cid-blob-/);

            const created = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.CreatePost}`, {
                actingActor: DEV_USER,
                body: { text: 'XRPC prompt', embed: { $type: 'dev.antiphony.embed.audio', audio: uploaded.blob } },
            });
            expect(created.status).toBe(200);
            const ref = JSON.parse(created.bodyText) as { uri: string; cid: string };
            expect(ref.uri).toContain('/dev.antiphony.audio.post/stub-prompt-');
            expect(ref.cid).toMatch(/^stub-cid-/);
            const postId = ref.uri.split('/').pop()!;

            const del = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.DeletePost}`, {
                actingActor: DEV_USER,
                body: { id: postId, replies: 'delete' },
            });
            expect(del.status).toBe(200);
            expect(JSON.parse(del.bodyText)).toMatchObject({ status: 'deleted', complete: true });

            const repeat = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.DeletePost}`, {
                actingActor: DEV_USER,
                body: { id: postId, replies: 'delete' },
            });
            expect(repeat.status).toBe(200);
            expect(JSON.parse(repeat.bodyText)).toMatchObject({ status: 'already-deleted', complete: true });

            const erase = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.EraseAuthor}`, {
                body: { authorId: JANE, replies: 'keep-with-did', limit: 100 },
            });
            expect(erase.status).toBe(200);
            const erased = JSON.parse(erase.bodyText) as { complete: boolean; deleted: unknown[] };
            expect(erased.complete).toBe(true);
            expect(erased.deleted.length).toBeGreaterThan(0);
        });
    });

    it('answers an unhandled method with an XRPC error rather than a REST envelope', () => {
        const res = stubUpstream(fakeCtx(), 'POST', `/xrpc/${XRPC_NSID.RegisterPost}`, { body: {} });
        expect(res.status).toBe(501);
        const body = JSON.parse(res.bodyText);
        expect(body).toEqual({ error: 'MethodNotImplemented', message: expect.any(String) });
        expect(body).not.toHaveProperty('success');
    });
});
