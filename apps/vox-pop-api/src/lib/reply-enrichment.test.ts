import { describe, it, expect, vi, beforeEach } from 'vitest';

const callAntiphonyJson = vi.fn();
const get = vi.fn();
const update = vi.fn();

vi.mock('./antiphony-client.js', () => ({ callAntiphonyJson }));
vi.mock('../adapters/outbound/firebase/reply-app-enrichment-service.js', () => ({
    replyAppEnrichmentService: { get, update },
}));

const { runReplyEnrichment } = await import('./reply-enrichment.js');

/** A minimal valid `AntiphonyPostView` with a controllable transcribe stage. */
function postView(opts: { stage?: string; transcript?: unknown } = {}) {
    const embed: Record<string, unknown> = {
        $type: 'dev.antiphony.embed.audio#view',
        url: 'https://cdn.example/a.mp3',
    };
    if (opts.stage !== undefined) embed.processing = { transcribe: opts.stage };
    if (opts.transcript !== undefined) embed.transcript = opts.transcript;
    return {
        uri: 'at://did:plc:abc/dev.antiphony.audio.post/p1',
        cid: 'bafy',
        kind: 'reply',
        authorId: 'user-1',
        record: { $type: 'dev.antiphony.audio.post', text: '', createdAt: '2026-07-20T00:00:00.000Z' },
        embed,
        viewer: {},
    };
}

const okPost = (v: unknown) => callAntiphonyJson.mockResolvedValue({ ok: true, status: 200, data: v });

const scorer = {
    score: vi.fn().mockResolvedValue({
        sentiment: 'Positive',
        energyLevel: 'High',
        engagementScore: 8,
        tags: ['fan-mail'],
        summary: 'A kind note.',
    }),
};

beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue(null);
    update.mockResolvedValue(undefined);
});

describe('runReplyEnrichment', () => {
    it('scores a ready transcript and writes the AI cluster', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'hello there' } }));

        const outcome = await runReplyEnrichment('p1', { scorer });

        expect(outcome).toEqual({ status: 'scored' });
        expect(scorer.score).toHaveBeenCalledWith('hello there');
        expect(update).toHaveBeenCalledWith('p1', expect.objectContaining({
            aiStatus: 'complete',
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 8,
            aiLabels: ['fan-mail'],
        }));
    });

    it('never writes the transcript into the fallback slot', async () => {
        // The composed read is Antiphony-first; a copy here would go stale.
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'hello there' } }));

        await runReplyEnrichment('p1', { scorer });

        expect(update.mock.calls[0][1]).not.toHaveProperty('transcription');
    });

    it('falls back to joining segments when the rollup text is absent', async () => {
        okPost(postView({
            stage: 'ready',
            transcript: { segments: [
                { startMs: 0, endMs: 10, text: 'one' },
                { startMs: 10, endMs: 20, text: 'two' },
            ] },
        }));

        await runReplyEnrichment('p1', { scorer });

        expect(scorer.score).toHaveBeenCalledWith('one two');
    });

    it('returns pending without writing while the stage is still running', async () => {
        okPost(postView({ stage: 'pending' }));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'pending' });
        expect(update).not.toHaveBeenCalled();
        expect(scorer.score).not.toHaveBeenCalled();
    });

    it('records a terminal dead end when Antiphony fails the stage', async () => {
        okPost(postView({ stage: 'failed' }));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({
            status: 'unavailable', reason: 'failed',
        });
        expect(update).toHaveBeenCalledWith('p1', {
            aiStatus: 'error', aiError: 'Antiphony transcription failed',
        });
    });

    it('maps a skipped stage to skipped_too_short', async () => {
        okPost(postView({ stage: 'skipped' }));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({
            status: 'unavailable', reason: 'skipped',
        });
        expect(update).toHaveBeenCalledWith('p1', expect.objectContaining({
            aiStatus: 'skipped_too_short',
        }));
    });

    it('reports posts that never opted into transcription as backfill candidates', async () => {
        okPost(postView({}));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({
            status: 'unavailable', reason: 'not-requested',
        });
        // Nothing written: these are recoverable via PATCH, not dead.
        expect(update).not.toHaveBeenCalled();
    });

    it('short-circuits when the reply is already complete', async () => {
        get.mockResolvedValue({ id: 'p1', aiStatus: 'complete' });

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'already-complete' });
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('re-scores a complete reply when forced (the recompute path)', async () => {
        get.mockResolvedValue({ id: 'p1', aiStatus: 'complete' });
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'new take' } }));

        expect(await runReplyEnrichment('p1', { scorer, force: true })).toEqual({ status: 'scored' });
        expect(scorer.score).toHaveBeenCalledWith('new take');
    });

    it('stays retryable when scoring throws', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'hi' } }));
        const failing = { score: vi.fn().mockRejectedValue(new Error('503')) };

        expect(await runReplyEnrichment('p1', { scorer: failing })).toMatchObject({ status: 'error' });
        // Crucially NOT marked complete/error in the record — a transient Gemini
        // outage must not permanently mark a good reply as unscoreable.
        expect(update).not.toHaveBeenCalled();
    });

    it('stays retryable when the upstream read fails', async () => {
        callAntiphonyJson.mockResolvedValue({
            ok: false, status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'r' },
        });

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expect(update).not.toHaveBeenCalled();
    });

    it('treats ready-but-empty as retryable rather than scoring an empty string', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: '   ' } }));

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expect(scorer.score).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });

    it('runs without a Hono context', async () => {
        okPost(postView({ stage: 'pending' }));

        await runReplyEnrichment('p1', { scorer });

        expect(callAntiphonyJson).toHaveBeenCalledWith(null, 'GET', '/api/v1/posts/p1');
    });
});
