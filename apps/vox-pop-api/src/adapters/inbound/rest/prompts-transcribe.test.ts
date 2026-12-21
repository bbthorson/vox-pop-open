import { describe, it, expect, vi, beforeEach } from 'vitest';
import { XRPC_NSID } from 'shared/nsid';
import { antiphonyError, antiphonyOk, makeAntiphonyPost } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';

/**
 * Tests for `POST /api/v1/prompts/{postId}/transcribe`: the author asks
 * Antiphony to transcribe a prompt recorded before creation opted in.
 *
 * Two seams are mocked: `getAntiphonyPost` (the ownership read) and
 * `callAntiphonyXrpc` (the `reprocessPost` call), so the assertions are about
 * what the route decides to send, and whether it sends at all.
 */

vi.mock('../../../lib/antiphony-client.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/antiphony-client.js')>();
    return { ...actual, getAntiphonyPost: vi.fn() };
});
vi.mock('../../../lib/antiphony-xrpc.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/antiphony-xrpc.js')>();
    return { ...actual, callAntiphonyXrpc: vi.fn() };
});
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getOrgPromptOwnership: vi.fn(async () => null),
    getOrgRemoteReply: vi.fn(async () => null),
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { getAntiphonyPost } = await import('../../../lib/antiphony-client.js');
const { callAntiphonyXrpc } = await import('../../../lib/antiphony-xrpc.js');

type Stage = 'pending' | 'ready' | 'failed' | 'skipped';

const promptPost = (
    over: { isAuthor?: boolean; kind?: 'prompt' | 'reply'; audio?: boolean; transcribe?: Stage } = {},
) =>
    makeAntiphonyPost({
        id: 'p1',
        kind: over.kind ?? 'prompt',
        authorId: 'owner-uid',
        record: { text: 'What was your best concert?', createdAt: '2026-09-01T00:00:00.000Z' },
        ...(over.audio === false
            ? {}
            : {
                  embed: {
                      $type: 'dev.antiphony.embed.audio#view',
                      url: 'https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fcid',
                      ...(over.transcribe ? { processing: { transcribe: over.transcribe } } : {}),
                  },
              }),
        viewer: { isAuthor: over.isAuthor ?? true, canReply: true },
    });

const postRead = (post: ReturnType<typeof promptPost>) =>
    vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(post));

/** What upstream answers with once the stage has been requested. */
const reprocessed = (transcribe: Stage | undefined) =>
    vi.mocked(callAntiphonyXrpc).mockResolvedValue({
        ok: true,
        status: 200,
        data: transcribe ? { embed: { processing: { transcribe } } } : {},
    });

const xrpcFailure = (status: number, error: string) =>
    vi.mocked(callAntiphonyXrpc).mockResolvedValue({ ok: false, kind: 'xrpc', status, error, message: error });

const post = (postId = 'p1', init: RequestInit = { headers: asUser('owner-uid') }) =>
    app().request(`/api/v1/prompts/${postId}/transcribe`, { method: 'POST', ...init });

beforeEach(() => {
    vi.resetAllMocks();
});

describe('POST /api/v1/prompts/{postId}/transcribe', () => {
    it('asks Antiphony for the transcribe stage alone, as the viewer, and reports pending', async () => {
        postRead(promptPost());
        reprocessed('pending');

        const res = await post();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { transcriptStatus: 'pending' } });
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
        const [, call, , opts] = vi.mocked(callAntiphonyXrpc).mock.calls[0];
        expect(call).toEqual({
            type: 'procedure',
            nsid: XRPC_NSID.ReprocessPost,
            input: { id: 'p1', processing: { transcribe: true } },
        });
        expect(opts).toEqual({ actingActor: 'owner-uid' });
    });

    it('never sends trim, or any other stage: a published prompt keeps the audio its links play', async () => {
        postRead(promptPost());
        reprocessed('pending');

        await post();

        const call = vi.mocked(callAntiphonyXrpc).mock.calls[0][1];
        const processing = (call as { input: { processing: Record<string, unknown> } }).input.processing;
        expect(Object.keys(processing)).toEqual(['transcribe']);
        expect(processing).not.toHaveProperty('trim');
        expect(JSON.stringify(call)).not.toContain('trim');
    });

    it('reports ready when the upstream stage already settled', async () => {
        postRead(promptPost());
        reprocessed('ready');

        const res = await post();
        expect((await res.json()).data).toEqual({ transcriptStatus: 'ready' });
    });

    it('reports pending when the upstream view carries no stage state', async () => {
        postRead(promptPost());
        reprocessed(undefined);

        const res = await post();
        expect((await res.json()).data).toEqual({ transcriptStatus: 'pending' });
    });

    it.each(['pending', 'ready'] as const)('does not call upstream when the stage is already %s', async (stage) => {
        postRead(promptPost({ transcribe: stage }));

        const res = await post();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { transcriptStatus: stage } });
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it.each(['failed', 'skipped'] as const)('asks again when the stage is %s', async (stage) => {
        postRead(promptPost({ transcribe: stage }));
        reprocessed('pending');

        const res = await post();

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ transcriptStatus: 'pending' });
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
    });

    it('401s without a session and reaches nothing upstream', async () => {
        const res = await post('p1', {});
        expect(res.status).toBe(401);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it("403s someone else's prompt without calling reprocessPost", async () => {
        postRead(promptPost({ isAuthor: false }));

        const res = await post();

        expect(res.status).toBe(403);
        expect((await res.json()).success).toBe(false);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('400s a reply id', async () => {
        postRead(promptPost({ kind: 'reply' }));

        const res = await post();

        expect(res.status).toBe(400);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('404s an unknown prompt', async () => {
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyError(404, 'Post not found'));

        const res = await post('nope');

        expect(res.status).toBe(404);
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    it('404s NO_AUDIO for a prompt with nothing recorded, without calling upstream', async () => {
        postRead(promptPost({ audio: false }));

        const res = await post();
        const body = await res.json();

        expect(res.status).toBe(404);
        expect(body.error.code).toBe('NO_AUDIO');
        expect(callAntiphonyXrpc).not.toHaveBeenCalled();
    });

    describe('upstream failures', () => {
        beforeEach(() => postRead(promptPost()));

        it.each([
            [403, 'Forbidden', 403],
            [404, 'RecordNotFound', 404],
            [400, 'InvalidRequest', 400],
            [429, 'RateLimitExceeded', 429],
            [500, 'InternalServerError', 502],
            [418, 'SomethingNew', 502],
        ])('maps an upstream %i %s to %i', async (upstreamStatus, error, expected) => {
            xrpcFailure(upstreamStatus, error);

            const res = await post();
            const body = await res.json();

            expect(res.status).toBe(expected);
            expect(body).toMatchObject({ success: false, error: { message: expect.any(String) } });
        });

        it('answers a missing service token as 503', async () => {
            vi.mocked(callAntiphonyXrpc).mockResolvedValue({
                ok: false,
                kind: 'transport',
                status: 503,
                message: 'Antiphony client not configured',
                timedOut: false,
            });
            expect((await post()).status).toBe(503);
        });

        it('answers a network failure or timeout as 502', async () => {
            vi.mocked(callAntiphonyXrpc).mockResolvedValue({
                ok: false,
                kind: 'transport',
                status: 502,
                message: 'Upstream service unavailable',
                timedOut: true,
            });
            expect((await post()).status).toBe(502);
        });

        it('answers a body that breaks the contract as 502', async () => {
            vi.mocked(callAntiphonyXrpc).mockResolvedValue({
                ok: false,
                kind: 'invalid',
                status: 502,
                message: 'bad',
                issues: [],
            });
            expect((await post()).status).toBe(502);
        });

        it("does not relay upstream's own message to the client", async () => {
            vi.mocked(callAntiphonyXrpc).mockResolvedValue({
                ok: false,
                kind: 'xrpc',
                status: 500,
                error: 'InternalServerError',
                message: 'stack trace at worker.ts:12',
            });
            const body = await (await post()).json();
            expect(JSON.stringify(body)).not.toContain('stack trace');
        });
    });
});
