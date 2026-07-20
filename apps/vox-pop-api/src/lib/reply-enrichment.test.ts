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

/**
 * Assert the ONLY write was the attempt stamp — nothing recorded an outcome.
 *
 * Deliberately stricter than "no `aiStatus` key". These cases replaced an
 * `expect(update).not.toHaveBeenCalled()` that had to change once every attempt
 * began stamping `aiAttemptedAt`; asserting the exact payload keeps the original
 * strength, so writing `sentiment` or `aiSummary` on a path with no transcript
 * still fails the test rather than slipping through a narrower check.
 */
function expectOnlyAttemptStamp() {
    expect(update.mock.calls).toEqual([['p1', { aiAttemptedAt: expect.any(Date) }]]);
}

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

    it('returns pending without recording an outcome while the stage is still running', async () => {
        okPost(postView({ stage: 'pending' }));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'pending' });
        expectOnlyAttemptStamp();
        expect(scorer.score).not.toHaveBeenCalled();
    });

    // The sweep orders its queue by `aiAttemptedAt` ascending, so a record that
    // fails without being stamped would stay at the head of the queue forever
    // and starve everything behind it. Stamping must therefore happen on the
    // failure paths too — which is why it's written up front, before the work.
    it.each([
        ['a still-pending stage', () => okPost(postView({ stage: 'pending' }))],
        ['a failed upstream read', () => callAntiphonyJson.mockResolvedValue({ ok: false, status: 502 })],
    ])('stamps aiAttemptedAt even on %s', async (_label, arrange) => {
        arrange();

        await runReplyEnrichment('p1', { scorer });

        expect(update).toHaveBeenCalledWith('p1', { aiAttemptedAt: expect.any(Date) });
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

    it('retires posts that never opted into transcription instead of re-sweeping them forever', async () => {
        okPost(postView({}));

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({
            status: 'unavailable', reason: 'not-requested',
        });
        // Must be terminal, not left `pending`: a record that stays pending is
        // re-claimed by every sweep pass forever, burning an upstream GET each
        // time and permanently occupying a slot in the bounded batch. The
        // backfill re-opens these by rewriting `aiStatus: 'pending'`, so
        // terminal here is recoverable, not final.
        expect(update).toHaveBeenCalledWith('p1', expect.objectContaining({
            aiStatus: 'skipped_too_short',
        }));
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
        expectOnlyAttemptStamp();
    });

    it('stays retryable when the upstream read fails', async () => {
        callAntiphonyJson.mockResolvedValue({
            ok: false, status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'r' },
        });

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expectOnlyAttemptStamp();
    });

    it('treats ready-but-empty as retryable rather than scoring an empty string', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: '   ' } }));

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expect(scorer.score).not.toHaveBeenCalled();
        expectOnlyAttemptStamp();
    });

    it('runs without a Hono context', async () => {
        okPost(postView({ stage: 'pending' }));

        await runReplyEnrichment('p1', { scorer });

        expect(callAntiphonyJson).toHaveBeenCalledWith(null, 'GET', '/api/v1/posts/p1');
    });
});
