import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Context } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPACE_NSID } from 'shared/nsid';
import { makeAntiphonyPost, makeAntiphonyReply } from '../testing/factories.js';

/**
 * The rule every other route's privacy rests on: the four reads of Antiphony
 * posts hide a private prompt and its reply unless asked not to
 * (`ReadPostOptions` in `antiphony-client.ts`).
 */

const upstream = vi.hoisted(() => ({ getPost: vi.fn(), getPosts: vi.fn(), listPosts: vi.fn(), getThread: vi.fn() }));
vi.mock('@antiphony/client', async (orig) => ({
    ...(await orig<typeof import('@antiphony/client')>()),
    createAntiphonyClient: () => upstream,
}));

const { getAntiphonyPost, getAntiphonyPosts, getAntiphonyThread, listAntiphonyPosts } = await import('./antiphony-client.js');
const { newestPrompt } = await import('./newest-prompt.js');
const { isPrivatePostUri, postIdFromUri, spaceRecordUri } = await import('./space-uri.js');

const DID = 'did:web:did.voxpop.audio';
const inSpace = (type: string, id: string) => spaceRecordUri(DID, { type, skey: 'k1' }, DID, 'dev.antiphony.audio.post', id);

const publicPost = makeAntiphonyPost({ id: 'public' });
const inboxReply = makeAntiphonyReply({ id: 'inbox', uri: inSpace(SPACE_NSID.Replies, 'inbox') });
const privatePost = makeAntiphonyPost({ id: 'private', uri: inSpace(SPACE_NSID.Private, 'private') });
const privateReply = makeAntiphonyReply({ id: 'private-reply', uri: inSpace(SPACE_NSID.Private, 'private-reply') });

const ids = (posts: { uri: string }[] | undefined) => posts?.map((p) => postIdFromUri(p.uri));

describe('isPrivatePostUri', () => {
    it('knows a private prompt’s space, in either spelling of a space URI', () => {
        expect(isPrivatePostUri(privatePost.uri)).toBe(true);
        expect(isPrivatePostUri(`at://${DID}/space/${SPACE_NSID.Private}/k1/${DID}/dev.antiphony.audio.post/x`)).toBe(true);
        expect(isPrivatePostUri(publicPost.uri)).toBe(false);
        expect(isPrivatePostUri(inboxReply.uri)).toBe(false);
    });
});

describe('reads of Antiphony posts', () => {
    beforeEach(() => {
        upstream.getPost.mockResolvedValue(privatePost);
        upstream.getPosts.mockResolvedValue({ posts: [publicPost, privatePost, inboxReply, privateReply] });
        upstream.listPosts.mockResolvedValue({ posts: [privatePost, publicPost], cursor: 'more' });
        upstream.getThread.mockResolvedValue({ parent: publicPost, replies: [inboxReply, privateReply], cursor: null });
    });

    it('getAntiphonyPost answers 404', async () => {
        const res = await getAntiphonyPost(null, 'private', { actingActor: 'author-1' });
        expect(res).toMatchObject({ ok: false, status: 404, errorBody: { error: { code: 'RecordNotFound' } } });
        expect(res.data).toBeUndefined();
        expect((await getAntiphonyPost(null, 'private', { includePrivate: true })).ok).toBe(true);
    });

    it('getAntiphonyPosts reports them missing', async () => {
        const wanted = ['public', 'private', 'inbox', 'private-reply'];
        const res = await getAntiphonyPosts(null, wanted);
        expect(ids(res.data?.posts)).toEqual(['public', 'inbox']);
        expect(res.data?.missing).toEqual(['private', 'private-reply']);
        expect((await getAntiphonyPosts(null, wanted, { includePrivate: true })).data?.missing).toEqual([]);
    });

    it('listAntiphonyPosts leaves them out', async () => {
        const res = await listAntiphonyPosts(null, { kind: 'prompt' });
        expect(ids(res.data?.items)).toEqual(['public']);
        expect(res.data?.nextCursor).toBe('more');
        expect(ids((await listAntiphonyPosts(null, {}, { includePrivate: true })).data?.items)).toHaveLength(2);
    });

    it('getAntiphonyThread hides a private parent and private replies', async () => {
        expect(ids((await getAntiphonyThread(null, { id: 'public' })).data?.replies as { uri: string }[])).toEqual(['inbox']);
        upstream.getThread.mockResolvedValue({ parent: privatePost, replies: [privateReply], cursor: null });
        expect((await getAntiphonyThread(null, { id: 'private' })).status).toBe(404);
    });

    it('reads past a page that is all private, so it never looks like the end', async () => {
        upstream.listPosts
            .mockResolvedValueOnce({ posts: [privatePost], cursor: 'two' })
            .mockResolvedValueOnce({ posts: [publicPost], cursor: null });
        const res = await listAntiphonyPosts(null, { kind: 'prompt', limit: 1 });
        expect(ids(res.data?.items)).toEqual(['public']);
        expect(res.data?.nextCursor).toBeNull();
        expect(upstream.listPosts.mock.calls[1][0]).toMatchObject({ cursor: 'two', kind: 'prompt' });
    });

    it('gives up looking after a bounded number of pages', async () => {
        upstream.listPosts.mockResolvedValue({ posts: [privatePost], cursor: 'again' });
        const res = await listAntiphonyPosts(null, { kind: 'prompt' });
        expect(res.data).toEqual({ items: [], nextCursor: 'again' });
        expect(upstream.listPosts).toHaveBeenCalledTimes(10);
    });

    it('newestPrompt skips a private one, so a caller still hears the greeting', async () => {
        const prompt = await newestPrompt(new Context(new Request('https://api.test/')), 'author-1');
        expect(prompt && postIdFromUri(prompt.uri)).toBe('public');
    });
});

/** Each of these decides for itself who may see the post. Add to it only with that check in hand. */
const MAY_READ_PRIVATE = [
    'adapters/inbound/rest/replies.ts', // GET /replies/mine: the viewer's own recordings
    'lib/antiphony-client.ts', // where the option is defined
    'lib/private-prompts.ts', // behind private-prompt-access.ts
    'lib/reply-deletion.ts', // a person deleting their own reply
];

describe('includePrivate', () => {
    it('is used only where the caller checks who is asking', () => {
        const root = join(import.meta.dirname, '..');
        const users = globSync('**/*.ts', { cwd: root })
            .filter((f) => !f.endsWith('.test.ts') && readFileSync(join(root, f), 'utf8').includes('includePrivate'))
            .sort();
        expect(users).toEqual(MAY_READ_PRIVATE);
    });
});
