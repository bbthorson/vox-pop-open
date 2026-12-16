import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyOk, makeAntiphonyPost, makeAntiphonyReply, makeProfile, profileMap } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';
import type { ComposedReplyView } from '../../../lib/composed-reply-view.js';
import type { ProfileView } from 'shared/types/views';

/**
 * Tests for `GET /api/v1/exports/replies`.
 *
 * The inbox paging (`lib/reply-feed.ts`) is covered through the feed route in
 * `replies.test.ts`, and the per-reply download resolution through
 * `replies-download.test.ts`. What is only testable here is the export's own
 * contract: the manifest shape, unique filenames, status defaulting to `all`,
 * one title read per distinct prompt, and the `original` / no-audio cases.
 */

vi.mock('../../../lib/reply-feed.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/reply-feed.js')>()),
    readInboxPage: vi.fn(),
}));
vi.mock('../../../lib/reply-identity.js', () => ({ resolveReplierIdentities: vi.fn() }));
vi.mock('../../../lib/audio-rendition.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/audio-rendition.js')>();
    return { ...actual, isRenditionReady: vi.fn() };
});
vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPosts: vi.fn(),
    fetchAntiphonyAudio: vi.fn(),
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

process.env.ANTIPHONY_RENDITIONS = 'true';

const { app } = await import('../../../app.js');
const { readInboxPage } = await import('../../../lib/reply-feed.js');
const { resolveReplierIdentities } = await import('../../../lib/reply-identity.js');
const { isRenditionReady } = await import('../../../lib/audio-rendition.js');
const { getAntiphonyPosts, fetchAntiphonyAudio } = await import('../../../lib/antiphony-client.js');
const { verifyMediaToken, MEDIA_TOKEN_TTL_SECONDS } = await import('../../../lib/media-token.js');

const SOURCE_URL = 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkreiaizikxqimn4f6c2zc6ei65u5fhqgagtjsxt42i6iyzyit5vd6obm';

const postUri = (id: string) => `at://x/dev.antiphony.audio.post/${id}`;

/** A composed inbox reply as `readInboxPage` returns it: a reply post plus its hydrated author. */
const reply = (
    id: string,
    opts: { prompt?: string; author?: Partial<ProfileView> & { id: string }; audio?: string | null } = {},
): ComposedReplyView => {
    const author = opts.author ?? { id: 'replier-uid', handle: 'alice.bsky.social' };
    const parent = { uri: postUri(opts.prompt ?? 'p1'), cid: 'c-p' };
    return {
        ...makeAntiphonyReply({
            id,
            authorId: author.id,
            record: { text: '', createdAt: '2026-08-06T00:00:00.000Z', reply: { root: parent, parent } },
            ...(opts.audio === null
                ? {}
                : { embed: { $type: 'dev.antiphony.embed.audio#view', url: opts.audio ?? SOURCE_URL, durationMs: 4200 } }),
        }),
        author: makeProfile(author),
        isRead: false,
        status: 'live',
    };
};

const get = (qs = '') => app().request(`/api/v1/exports/replies${qs}`, { headers: asUser('owner-uid') });

beforeEach(() => {
    vi.resetAllMocks();
    // An `original` fallback reads one byte of the stored blob for its type.
    vi.mocked(fetchAntiphonyAudio).mockImplementation(async () => ({
        ok: true,
        body: new Blob(['x']).stream(),
        contentType: 'audio/webm;codecs=opus',
        contentLength: 1,
    }));
    vi.mocked(resolveReplierIdentities).mockResolvedValue(
        profileMap({ id: 'owner-uid', handle: 'my.show' }),
    );
    vi.mocked(isRenditionReady).mockResolvedValue(true);
    vi.mocked(getAntiphonyPosts).mockImplementation(async (_c, ids) => {
        return antiphonyOk({
            posts: ids.map((id) =>
                makeAntiphonyPost({
                    id,
                    record: { title: id === 'p1' ? 'Best Concert Ever?' : 'Second Prompt', text: '', createdAt: '2026-09-01T00:00:00.000Z' },
                }),
            ),
            missing: [],
        });
    });
});

describe('GET /api/v1/exports/replies', () => {
    it('returns a manifest with scoped mp3 links and unique filenames', async () => {
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1aaaaaa'), reply('r2bbbbbb')],
            nextCursor: 'r2bbbbbb',
        });

        const res = await get();
        expect(res.status).toBe(200);
        const body = await res.json();

        expect(body.data.nextCursor).toBe('r2bbbbbb');
        expect(body.data.items).toHaveLength(2);
        const [first, second] = body.data.items;
        expect(first).toMatchObject({
            postId: 'r1aaaaaa',
            promptId: 'p1',
            promptTitle: 'Best Concert Ever?',
            createdAt: '2026-08-06T00:00:00.000Z',
            durationMs: 4200,
            replier: 'alice.bsky.social',
        });
        // Same replier, same prompt: the single-download name would collide.
        expect(first.download.filename).toBe('my-show-best-concert-ever-alice-bsky-social-r1aaaaaa.mp3');
        expect(second.download.filename).toBe('my-show-best-concert-ever-alice-bsky-social-r2bbbbbb.mp3');
        expect(first.download.format).toBe('mp3');
        expect(Date.parse(first.download.expiresAt)).toBeGreaterThan(Date.now());

        const url = new URL(first.download.url);
        expect(url.pathname.startsWith('/api/v1/media/')).toBe(true);
        const token = decodeURIComponent(url.pathname.slice('/api/v1/media/'.length));
        await expect(verifyMediaToken(token)).resolves.toEqual({
            postId: 'r1aaaaaa',
            uid: 'owner-uid',
            filename: 'my-show-best-concert-ever-alice-bsky-social-r1aaaaaa.mp3',
            format: 'mp3',
        });
    });

    it('defaults status to all and passes the filters through', async () => {
        vi.mocked(readInboxPage).mockResolvedValue({ ok: true, items: [], nextCursor: null });

        await get('?promptId=p1&cursor=abc&limit=10');
        expect(readInboxPage).toHaveBeenCalledWith(expect.anything(), 'owner-uid', {
            limit: 10,
            cursor: 'abc',
            filters: { promptId: 'p1', status: 'all', readStatus: 'all', from: null, to: null },
        });
    });

    it('reads all distinct prompt titles in one batched getAntiphonyPosts call', async () => {
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1', { prompt: 'p1' }), reply('r2', { prompt: 'p1' }), reply('r3', { prompt: 'p2' })],
            nextCursor: null,
        });

        const body = await (await get()).json();
        expect(getAntiphonyPosts).toHaveBeenCalledTimes(1);
        expect(getAntiphonyPosts).toHaveBeenCalledWith(expect.anything(), ['p1', 'p2'], { actingActor: 'owner-uid' });
        expect(body.data.items.map((i: { promptTitle: string }) => i.promptTitle)).toEqual([
            'Best Concert Ever?',
            'Best Concert Ever?',
            'Second Prompt',
        ]);
    });

    it('masks phone repliers and falls back to the original blob', async () => {
        vi.mocked(isRenditionReady).mockResolvedValue(false);
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1', { author: { id: 'caller', handle: '', phoneNumber: '+15551234567' } })],
            nextCursor: null,
        });

        const body = await (await get()).json();
        const [item] = body.data.items;
        expect(item.replier).toBe('caller 4567');
        expect(JSON.stringify(item)).not.toContain('5551234567');
        expect(item.download.format).toBe('original');
        // Through the media route like an mp3, named for what the bytes are,
        // and the discriminator survives the extension swap.
        expect(new URL(item.download.url).pathname.startsWith('/api/v1/media/')).toBe(true);
        expect(item.download.filename).toMatch(/-r1\.webm$/);
        expect(Date.parse(item.download.expiresAt)).toBeGreaterThan(Date.now());
    });

    it('names a replier with a handle by the handle alone, never any digits', async () => {
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1', { author: { id: 'jane-uid', handle: 'jane', phoneNumber: '+15551234567' } })],
            nextCursor: null,
        });

        const body = await (await get()).json();
        const [item] = body.data.items;
        expect(item.replier).toBe('jane');
        expect(item.download.filename).not.toMatch(/\d{4}/);
        expect(JSON.stringify(item)).not.toContain('4567');
    });

    it("never hands out a reply's signed original URL", async () => {
        // The signed playback URL used to be the manifest link, valid for about
        // an hour. It is now behind a five-minute media token like an mp3, and
        // the media route re-resolves a fresh signed URL itself.
        vi.mocked(isRenditionReady).mockResolvedValue(false);
        const signed = `${SOURCE_URL}&exp=1760003600&sig=AbC_-123`;
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1', { audio: signed })],
            nextCursor: null,
        });

        const body = await (await get()).json();
        const { download } = body.data.items[0];
        expect(download.format).toBe('original');
        expect(download.url).not.toContain('sig=');
        expect(Date.parse(download.expiresAt) - Date.now()).toBeLessThanOrEqual(MEDIA_TOKEN_TTL_SECONDS * 1000);
    });

    it('lists a reply with no audio with a null download', async () => {
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: true,
            items: [reply('r1', { audio: null })],
            nextCursor: null,
        });

        const body = await (await get()).json();
        expect(body.data.items[0].download).toBeNull();
        expect(isRenditionReady).not.toHaveBeenCalled();
    });

    it('rejects a page size over 50', async () => {
        const res = await get('?limit=51');
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('validation_failed');
    });

    it('requires a session', async () => {
        const res = await app().request('/api/v1/exports/replies');
        expect(res.status).toBe(401);
        expect((await res.json()).error.code).toBe('unauthenticated');
    });

    /**
     * A public operation may only return the codes it declares, so the
     * upstream's own error body (its message and code) is never relayed.
     */
    it("answers an upstream failure in the route's own codes", async () => {
        vi.mocked(readInboxPage).mockResolvedValue({
            ok: false,
            status: 503,
            errorBody: { success: false, error: { message: 'Antiphony client not configured', code: 'UPSTREAM_NOT_CONFIGURED' }, requestId: 'r' },
        });
        const res = await get();
        expect(res.status).toBe(503);
        const body = await res.json();
        expect(body.error.code).toBe('service_unavailable');
        expect(body.error.message).not.toMatch(/antiphony/i);

        vi.mocked(readInboxPage).mockResolvedValue({
            ok: false,
            status: 400,
            errorBody: { success: false, error: { message: 'bad cursor' }, requestId: 'r' },
        });
        const bad = await get('?cursor=nope');
        expect(bad.status).toBe(400);
        expect((await bad.json()).error.code).toBe('validation_failed');

        vi.mocked(readInboxPage).mockResolvedValue({
            ok: false,
            status: 500,
            errorBody: { success: false, error: { message: 'upstream failed' }, requestId: 'r' },
        });
        const other = await get();
        expect(other.status).toBe(502);
        expect((await other.json()).error.code).toBe('service_unavailable');
    });
});
