import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk, makeAntiphonyPost, makeAntiphonyReply } from '../../../testing/factories.js';
import { asUser, jsonRequest } from '../../../testing/requests.js';

/**
 * Every owner-only reply endpoint, driven with the REAL ownership guard.
 *
 * `replies.test.ts` and `replies-download.test.ts` stub `reply-ownership.js`
 * so each can test its route's own wiring, and `reply-ownership.test.ts` tests
 * the guard on its own. Between them nothing proved that an endpoint actually
 * runs the guard — a new writer that forgot to would pass both, because the
 * route test would never stub a denial for it. This file closes that: only
 * the Antiphony HTTP call is faked, so the decision is the guard's.
 *
 * The cast is the case that matters most: a STRANGER who wrote the reply.
 * Antiphony reports `viewer.isAuthor: true` on the reply for them — they are
 * its author — while the thread root belongs to someone else. A guard that
 * read `isAuthor` off the target instead of the root would wave them through
 * to the prompt owner's notes, triage status, read state and download.
 *
 * Adding an owner-only route under /api/v1/replies? Add it to OWNER_ONLY.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    replyAppEnrichmentService: { update: vi.fn(async () => undefined), getForThread: vi.fn(async () => new Map()) },
    // Not an org prompt: the org half of the reply access check
    // (`lib/reply-access.ts`) finds nothing and falls through.
    getOrgPromptOwnership: vi.fn(async () => null),
    getOrgRemoteReply: vi.fn(async () => null),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { getAntiphonyPost } = await import('../../../lib/antiphony-client.js');
const { replyAppEnrichmentService } = await import('../../../lib/ports/bindings.js');

const OWNER = 'owner-uid';
const REPLIER = 'replier-uid';

/** The reply as Antiphony shows it to `viewer`: its author is the replier. */
const replyPost = (viewer: string) =>
    makeAntiphonyReply({
        id: 'r1',
        parentId: 'p1',
        authorId: REPLIER,
        embed: { $type: 'dev.antiphony.embed.audio#view', url: 'https://api.antiphony.dev/api/v1/audio?url=x' },
        viewer: { isAuthor: viewer === REPLIER, canReply: true },
    });

/** The thread root as Antiphony shows it to `viewer`: its author is the owner. */
const promptPost = (viewer: string) =>
    makeAntiphonyPost({
        id: 'p1',
        authorId: OWNER,
        viewer: { isAuthor: viewer === OWNER, canReply: true },
    });

/** Antiphony, answering post reads as the acting actor. Unknown ids 404. */
function antiphonyAs(viewer: string) {
    vi.mocked(getAntiphonyPost).mockImplementation(async (_c, postId) => {
        if (postId === 'r1') return antiphonyOk(replyPost(viewer));
        if (postId === 'p1') return antiphonyOk(promptPost(viewer));
        return antiphonyError(404);
    });
}

const OWNER_ONLY: { name: string; method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: unknown; writes: boolean }[] = [
    { name: 'PATCH notes', method: 'PATCH', path: '/api/v1/replies/r1/notes', body: { notes: 'x' }, writes: true },
    { name: 'PATCH status', method: 'PATCH', path: '/api/v1/replies/r1/status', body: { status: 'archived' }, writes: true },
    { name: 'POST read', method: 'POST', path: '/api/v1/replies/r1/read', writes: true },
    { name: 'DELETE read', method: 'DELETE', path: '/api/v1/replies/r1/read', writes: true },
    { name: 'GET download', method: 'GET', path: '/api/v1/replies/r1/download', writes: false },
];

/** `route` requested as `uid`. */
const call = (route: (typeof OWNER_ONLY)[number], uid: string) =>
    app().request(route.path, jsonRequest(route.method, route.body, asUser(uid)));

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(replyAppEnrichmentService.update).mockResolvedValue(undefined);
});

describe.each(OWNER_ONLY)('$name — real ownership guard', (route) => {
    it('403s the replier, who authored the reply but not the thread, and writes nothing', async () => {
        antiphonyAs(REPLIER);

        const res = await call(route, REPLIER);

        expect(res.status).toBe(403);
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('403s an unrelated signed-in user and writes nothing', async () => {
        antiphonyAs('stranger-uid');

        const res = await call(route, 'stranger-uid');

        expect(res.status).toBe(403);
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('404s a reply Antiphony will not show the viewer, and writes nothing', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyError(404));

        const res = await call(route, 'stranger-uid');

        expect(res.status).toBe(404);
        expect(replyAppEnrichmentService.update).not.toHaveBeenCalled();
    });

    it('lets the thread owner through', async () => {
        antiphonyAs(OWNER);

        const res = await call(route, OWNER);

        // Download goes on to build a media URL, which is replies-download's
        // concern; here it is enough that the guard did not refuse.
        expect([403, 404]).not.toContain(res.status);
        if (route.writes) {
            expect(res.status).toBe(200);
            expect(replyAppEnrichmentService.update).toHaveBeenCalledWith('r1', expect.anything());
        }
    });
});
