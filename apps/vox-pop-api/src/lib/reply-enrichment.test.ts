import { describe, it, expect, vi, beforeEach } from 'vitest';

const getAntiphonyPost = vi.fn();
const get = vi.fn();
const update = vi.fn();
const loadUserProfile = vi.fn();
const readReplyEnrichmentCreatedAt = vi.fn();
const deletePostAppState = vi.fn();

vi.mock('./antiphony-client.js', () => ({ getAntiphonyPost }));
vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    replyAppEnrichmentService: { get, update },
    readReplyEnrichmentCreatedAt,
    deletePostAppState,
    getOrgPromptOwnership: async () => null,
    getOrgRemoteReply: async () => null,
}));
vi.mock('../adapters/outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile,
    loadUserProfiles: vi.fn(),
}));

const { runReplyEnrichment, NOT_FOUND_GRACE_MS } = await import('./reply-enrichment.js');

/**
 * A minimal valid `AntiphonyPostView` with a controllable transcribe stage.
 *
 * Carries a real `reply.root.uri` because the tier gate resolves the *prompt
 * author* — the payer — through it. A fixture without one models a malformed
 * post, which `resolveOwnerTier` deliberately treats as `free`; the
 * `describe('tier gate')` block below covers that case explicitly.
 */
function postView(opts: { stage?: string; transcript?: unknown; rootUri?: string | null } = {}) {
    const embed: Record<string, unknown> = {
        $type: 'dev.antiphony.embed.audio#view',
        url: 'https://cdn.example/a.mp3',
    };
    if (opts.stage !== undefined) embed.processing = { transcribe: opts.stage };
    if (opts.transcript !== undefined) embed.transcript = opts.transcript;
    const rootUri =
        opts.rootUri === undefined ? 'at://did:plc:abc/dev.antiphony.audio.post/root1' : opts.rootUri;
    return {
        uri: 'at://did:plc:abc/dev.antiphony.audio.post/p1',
        cid: 'bafy',
        kind: 'reply',
        authorId: 'user-1',
        record: {
            $type: 'dev.antiphony.audio.post',
            text: '',
            createdAt: '2026-07-20T00:00:00.000Z',
            // `ReplyRefSchema` requires BOTH root and parent — a direct reply
            // to a prompt points at the same post twice.
            ...(rootUri
                ? {
                      reply: {
                          root: { uri: rootUri, cid: 'bafyroot' },
                          parent: { uri: rootUri, cid: 'bafyroot' },
                      },
                  }
                : {}),
        },
        embed,
        viewer: {},
    };
}

const okPost = (v: unknown) => getAntiphonyPost.mockResolvedValue({ ok: true, status: 200, data: v });

const scorer = {
    score: vi.fn().mockResolvedValue({
        sentiment: 'Positive',
        energyLevel: 'High',
        engagementScore: 8,
    }),
};

beforeEach(() => {
    get.mockResolvedValue(null);
    update.mockResolvedValue(undefined);
    // Default the payer to a paid account so the tests that are about the
    // enrichment pipeline stay about the enrichment pipeline. The gate has its
    // own block below, which sets this to 'free' explicitly.
    loadUserProfile.mockResolvedValue({ id: 'user-1', tier: 'creator_pro' });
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
    expect(update.mock.calls).toEqual([['p1', { aiAttemptedAt: expect.any(Date), aiError: null }]]);
}

/**
 * A retryable failure: the attempt stamp, then the reason — and nothing else.
 * No `aiStatus` (the reply must stay `pending` for the sweep) and no score.
 */
function expectRetryableReason(reason: RegExp) {
    expect(update.mock.calls).toEqual([
        ['p1', { aiAttemptedAt: expect.any(Date), aiError: null }],
        ['p1', { aiError: expect.stringMatching(reason) }],
    ]);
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
        }));
        // The Clef scorer writes no text; nothing should claim a summary or tags.
        expect(update.mock.calls.at(-1)![1]).not.toHaveProperty('aiSummary');
        expect(update.mock.calls.at(-1)![1]).not.toHaveProperty('aiLabels');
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
        ['a failed upstream read', () => getAntiphonyPost.mockResolvedValue({ ok: false, status: 502 })],
    ])('stamps aiAttemptedAt even on %s', async (_label, arrange) => {
        arrange();

        await runReplyEnrichment('p1', { scorer });

        expect(update).toHaveBeenCalledWith('p1', { aiAttemptedAt: expect.any(Date), aiError: null });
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
        expect(getAntiphonyPost).not.toHaveBeenCalled();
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
        // Crucially NOT marked complete/error in the record — a transient model
        // outage must not permanently mark a good reply as unscoreable. The
        // reason IS recorded, so the admin console can tell this apart from a
        // reply still waiting on its transcript.
        expectRetryableReason(/^Retrying: scoring failed: 503$/);
    });

    it('stays retryable when the upstream read fails', async () => {
        getAntiphonyPost.mockResolvedValue({
            ok: false, status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'r' },
        });

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expectRetryableReason(/^Retrying: post read failed \(Antiphony 502\): Upstream service unavailable$/);
    });

    describe('a 404 from Antiphony', () => {
        const notFound = () =>
            getAntiphonyPost.mockResolvedValue({
                ok: false, status: 404,
                errorBody: { success: false, error: { message: 'Post not found: p1' }, requestId: 'r' },
            });

        it('stays retryable inside the grace window (propagation lag after create)', async () => {
            notFound();
            readReplyEnrichmentCreatedAt.mockResolvedValue(new Date(Date.now() - 60_000));

            expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
            expectRetryableReason(/^Retrying: post read failed \(Antiphony 404\): Post not found: p1$/);
        });

        it('is marked terminal past the grace window, and never deleted', async () => {
            notFound();
            readReplyEnrichmentCreatedAt.mockResolvedValue(new Date(Date.now() - NOT_FOUND_GRACE_MS - 1));

            expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'unavailable', reason: 'not-found' });
            expect(update).toHaveBeenCalledWith('p1', {
                aiStatus: 'error',
                aiError: 'Post not found at Antiphony (404): Post not found: p1',
            });
            expect(deletePostAppState).not.toHaveBeenCalled();
        });

        it('stays retryable when the record has no row to date it by', async () => {
            notFound();
            readReplyEnrichmentCreatedAt.mockResolvedValue(null);

            expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        });

        it('does not consult the record age for other failures', async () => {
            getAntiphonyPost.mockResolvedValue({
                ok: false, status: 502,
                errorBody: { success: false, error: { message: 'down' }, requestId: 'r' },
            });

            await runReplyEnrichment('p1', { scorer });
            expect(readReplyEnrichmentCreatedAt).not.toHaveBeenCalled();
        });
    });

    it('treats ready-but-empty as retryable rather than scoring an empty string', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: '   ' } }));

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({ status: 'error' });
        expect(scorer.score).not.toHaveBeenCalled();
        expectRetryableReason(/^Retrying: transcript ready but empty$/);
    });

    it('caps a long failure reason', async () => {
        const failing = { score: vi.fn().mockRejectedValue(new Error('x'.repeat(5_000))) };
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'hello' } }));

        await runReplyEnrichment('p1', { scorer: failing });

        expect(update.mock.calls.at(-1)![1].aiError.length).toBe(300);
    });

    it('stays retryable even when recording the reason fails', async () => {
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'hello' } }));
        update.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('db down'));
        const failing = { score: vi.fn().mockRejectedValue(new Error('503')) };

        expect(await runReplyEnrichment('p1', { scorer: failing })).toEqual({
            status: 'error',
            message: 'scoring failed: 503',
        });
    });

    it('runs without a Hono context', async () => {
        okPost(postView({ stage: 'pending' }));

        await runReplyEnrichment('p1', { scorer });

        expect(getAntiphonyPost).toHaveBeenCalledWith(null, 'p1');
    });
});

/**
 * The `enrichment.ai-metadata` gate.
 *
 * The design decision this pins down: the gate is **ingest-side**, so the LLM
 * call never happens for a free account. A read-side gate (compute it, hide it)
 * was the alternative, and it would have contradicted the `compute_cost`
 * rationale the feature is sold on. `expect(scorer.score).not.toHaveBeenCalled()`
 * is the assertion that keeps that honest — a future refactor that quietly moves
 * the check downstream fails here rather than on the invoice.
 */
describe('runReplyEnrichment — tier gate', () => {
    const readyPost = () =>
        okPost(postView({ stage: 'ready', transcript: { segments: [], text: 'a real reply' } }));

    it('skips scoring entirely when the prompt author is free', async () => {
        readyPost();
        loadUserProfile.mockResolvedValue({ id: 'owner-1', tier: 'free' });

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'gated' });
        // THE assertion — the whole point of gating ingest-side.
        expect(scorer.score).not.toHaveBeenCalled();
    });

    it('records `gated` so the client can tell it from `pending`', async () => {
        readyPost();
        loadUserProfile.mockResolvedValue({ id: 'owner-1', tier: 'free' });

        await runReplyEnrichment('p1', { scorer });

        expect(update).toHaveBeenCalledWith(
            'p1',
            expect.objectContaining({ aiStatus: 'gated' }),
        );
    });

    it('scores normally when the prompt author is creator_pro', async () => {
        readyPost();
        loadUserProfile.mockResolvedValue({ id: 'owner-1', tier: 'creator_pro' });

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'scored' });
        expect(scorer.score).toHaveBeenCalledWith('a real reply');
    });

    /**
     * The payer is the PROMPT author, not the replier. A listener leaving a
     * voice reply has usually never heard of Vox Pop; billing the scoring to
     * them would mean no creator's gate ever applies.
     */
    it('resolves the tier from the thread root, not the replier', async () => {
        getAntiphonyPost.mockImplementation((_c: unknown, postId: string) => {
            if (postId === 'p1') {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    data: postView({ stage: 'ready', transcript: { segments: [], text: 'hi' } }),
                });
            }
            // The thread root — a prompt, authored by someone else entirely.
            return Promise.resolve({
                ok: true,
                status: 200,
                data: {
                    uri: 'at://did:plc:abc/dev.antiphony.audio.post/root1',
                    cid: 'bafyroot',
                    kind: 'prompt',
                    authorId: 'prompt-owner',
                    record: {
                        $type: 'dev.antiphony.audio.post',
                        text: '',
                        title: 'A prompt',
                        createdAt: '2026-07-20T00:00:00.000Z',
                    },
                    viewer: {},
                },
            });
        });
        loadUserProfile.mockResolvedValue({ id: 'prompt-owner', tier: 'creator_pro' });

        await runReplyEnrichment('p1', { scorer });

        // Never 'user-1', which is the REPLIER.
        expect(loadUserProfile).toHaveBeenCalledWith('prompt-owner');
    });

    // Fails closed on every ambiguity. The alternative — defaulting to paid on a
    // resolution failure — would quietly score every reply in the product, which
    // is exactly the cost this gate exists to stop.
    it('treats a reply with no thread root as free rather than scoring it', async () => {
        okPost(
            postView({
                stage: 'ready',
                transcript: { segments: [], text: 'orphan' },
                rootUri: null,
            }),
        );

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'gated' });
        expect(scorer.score).not.toHaveBeenCalled();
        expect(loadUserProfile).not.toHaveBeenCalled();
    });

    it('treats a legacy profile with no tier as free', async () => {
        readyPost();
        loadUserProfile.mockResolvedValue({ id: 'owner-1' });

        expect(await runReplyEnrichment('p1', { scorer })).toEqual({ status: 'gated' });
        expect(scorer.score).not.toHaveBeenCalled();
    });

    /**
     * The gate sits AFTER the transcript checks on purpose: a post that can
     * never be scored must reach the same terminal state for both tiers, so an
     * upgrade doesn't inherit a queue of posts marked `gated` that were in fact
     * broken.
     */
    it('reports an unscoreable post as unavailable, not gated, even for a free owner', async () => {
        okPost(postView({ stage: 'failed' }));
        loadUserProfile.mockResolvedValue({ id: 'owner-1', tier: 'free' });

        expect(await runReplyEnrichment('p1', { scorer })).toMatchObject({
            status: 'unavailable',
        });
    });
});
