import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono, type Context } from 'hono';

/**
 * Unit tests for `assertViewerOwnsThreadRoot` (Stream 4 F4 author-tier guard).
 * Antiphony reads are mocked via `getAntiphonyPost`; the guard's job is to
 * resolve the thread root and check ITS `viewer.isAuthor` (the recipient owns a
 * reply's annotations, not the replier).
 */

vi.mock('./antiphony-client.js', () => ({ getAntiphonyPost: vi.fn() }));
// The org half of the reply access check (`reply-access.ts`).
vi.mock('./ports/bindings.js', () => ({ getOrgPromptOwnership: vi.fn(), getOrgRemoteReply: async () => null }));
vi.mock('./ports/bindings-identity.js', () => ({ organizationService: { getMemberRole: vi.fn() } }));

const { assertViewerOwnsThreadRoot, loadOwnedThreadContext, loadHearableThreadContext } = await import(
    './reply-ownership.js'
);
const { getAntiphonyPost } = await import('./antiphony-client.js');
const { getOrgPromptOwnership } = await import('./ports/bindings.js');
const { organizationService } = await import('./ports/bindings-identity.js');

// A real Hono Context, captured from a throwaway app. Only `get('requestId')`
// is read (by errorEnvelope).
const c = await (async () => {
    const app = new Hono();
    let captured: Context | undefined;
    app.get('/', (ctx) => {
        ctx.set('requestId', 'req-1');
        captured = ctx;
        return ctx.text('');
    });
    await app.request('/');
    if (!captured) throw new Error('no context captured');
    return captured;
})();

const replyPost = (rootId: string, viewer = { isAuthor: false, canReply: true }) => ({
    uri: 'at://x/dev.antiphony.audio.post/r1',
    cid: 'c-r1',
    kind: 'reply' as const,
    authorId: 'replier',
    record: {
        text: '',
        createdAt: new Date('2026-07-05T00:00:00.000Z'),
        reply: {
            root: { uri: `at://x/dev.antiphony.audio.post/${rootId}`, cid: 'c-root' },
            parent: { uri: `at://x/dev.antiphony.audio.post/${rootId}`, cid: 'c-root' },
        },
    },
    viewer,
});

const rootPost = (viewer: { isAuthor: boolean; canReply: boolean }) => ({
    uri: 'at://x/dev.antiphony.audio.post/p1',
    cid: 'c-p1',
    kind: 'prompt' as const,
    authorId: 'owner',
    record: { text: 'q', createdAt: new Date('2026-07-05T00:00:00.000Z') },
    viewer,
});

beforeEach(() => vi.resetAllMocks());

describe('assertViewerOwnsThreadRoot', () => {
    it('resolves the thread root and returns ok when the viewer owns it', async () => {
        vi.mocked(getAntiphonyPost)
            .mockResolvedValueOnce({ ok: true, status: 200, data: replyPost('p1') })
            .mockResolvedValueOnce({ ok: true, status: 200, data: rootPost({ isAuthor: true, canReply: true }) });

        const result = await assertViewerOwnsThreadRoot(c, 'r1', 'owner');

        expect(result).toEqual({ ok: true });
        // Two reads: the reply, then its thread root (p1).
        expect(getAntiphonyPost).toHaveBeenNthCalledWith(2, expect.anything(), 'p1', expect.anything());
    });

    it('403s when the viewer does NOT own the thread root (e.g. the replier)', async () => {
        vi.mocked(getAntiphonyPost)
            .mockResolvedValueOnce({ ok: true, status: 200, data: replyPost('p1') })
            .mockResolvedValueOnce({ ok: true, status: 200, data: rootPost({ isAuthor: false, canReply: true }) });

        const result = await assertViewerOwnsThreadRoot(c, 'r1', 'replier');

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.status).toBe(403);
    });

    it('relays a 404 when the target post is missing (no second read)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'req-1' },
        });

        const result = await assertViewerOwnsThreadRoot(c, 'missing', 'owner');

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.status).toBe(404);
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('502s a malformed reply missing its thread-root uri (never falls back to the reply itself)', async () => {
        const malformed = {
            ...replyPost('p1', { isAuthor: true, canReply: true }),
            record: { text: '', createdAt: new Date('2026-07-05T00:00:00.000Z') }, // reply kind, no reply.root
        };
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: malformed });

        // The replier would own their own reply (isAuthor:true above) — the guard
        // must reject rather than let that authorize the replier.
        const result = await assertViewerOwnsThreadRoot(c, 'r1', 'replier');

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.status).toBe(502);
        // No second read — we bail before resolving a root.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });

    it('checks the target directly when it IS the root (a prompt id, one read)', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: rootPost({ isAuthor: true, canReply: true }),
        });

        const result = await assertViewerOwnsThreadRoot(c, 'p1', 'owner');

        expect(result).toEqual({ ok: true });
        expect(getAntiphonyPost).toHaveBeenCalledTimes(1);
    });
});

/**
 * The variant that keeps the posts the guard already read. Same authorization,
 * so these only cover the difference: what comes back, and that a rejection
 * still carries nothing.
 */
describe('loadOwnedThreadContext', () => {
    it('returns both the target and the resolved root on success', async () => {
        const reply = replyPost('p1');
        const root = rootPost({ isAuthor: true, canReply: true });
        vi.mocked(getAntiphonyPost)
            .mockResolvedValueOnce({ ok: true, status: 200, data: reply })
            .mockResolvedValueOnce({ ok: true, status: 200, data: root });

        const result = await loadOwnedThreadContext(c, 'r1', 'owner');

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.target).toEqual(reply);
            expect(result.root).toEqual(root);
        }
        // Still two reads, not four — the whole point of the variant.
        expect(getAntiphonyPost).toHaveBeenCalledTimes(2);
    });

    it('returns the target as its own root when the id IS the prompt', async () => {
        const root = rootPost({ isAuthor: true, canReply: true });
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce({ ok: true, status: 200, data: root });

        const result = await loadOwnedThreadContext(c, 'p1', 'owner');

        expect(result.ok).toBe(true);
        if (result.ok) expect(result.target).toEqual(result.root);
    });

    it('carries no posts when the viewer is not the owner', async () => {
        vi.mocked(getAntiphonyPost)
            .mockResolvedValueOnce({ ok: true, status: 200, data: replyPost('p1') })
            .mockResolvedValueOnce({ ok: true, status: 200, data: rootPost({ isAuthor: false, canReply: true }) });

        const result = await loadOwnedThreadContext(c, 'r1', 'replier');

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.status).toBe(403);
        expect(result).not.toHaveProperty('target');
    });
});

describe('loadHearableThreadContext', () => {
    const teammateReads = () =>
        vi.mocked(getAntiphonyPost)
            .mockResolvedValueOnce({ ok: true, status: 200, data: replyPost('p1') })
            .mockResolvedValueOnce({ ok: true, status: 200, data: rootPost({ isAuthor: false, canReply: true }) });

    it("lets a member of the prompt's org in", async () => {
        teammateReads();
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'owner' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');

        const result = await loadHearableThreadContext(c, 'r1', 'teammate');

        expect(result.ok).toBe(true);
        expect(organizationService.getMemberRole).toHaveBeenCalledWith('org-1', 'teammate');
    });

    it('403s someone outside the org, as the owner-only variant does', async () => {
        teammateReads();
        vi.mocked(getOrgPromptOwnership).mockResolvedValue({ orgId: 'org-1', authorUid: 'owner' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const result = await loadHearableThreadContext(c, 'r1', 'stranger');

        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.status).toBe(403);
    });

    it('403s on a personal prompt that is not the viewer\'s', async () => {
        teammateReads();
        vi.mocked(getOrgPromptOwnership).mockResolvedValue(null);

        const result = await loadHearableThreadContext(c, 'r1', 'stranger');

        expect(result.ok).toBe(false);
        expect(organizationService.getMemberRole).not.toHaveBeenCalled();
    });

    it('never asks the org on the owner-only variant', async () => {
        teammateReads();

        const result = await loadOwnedThreadContext(c, 'r1', 'teammate');

        expect(result.ok).toBe(false);
        expect(organizationService.getMemberRole).not.toHaveBeenCalled();
    });
});
