import { describe, it, expect, vi, beforeEach } from 'vitest';

const listByAiStatus = vi.fn();
const runReplyEnrichment = vi.fn();

vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    replyAppEnrichmentService: { listByAiStatus },
}));
vi.mock('./reply-enrichment.js', () => ({ runReplyEnrichment }));

const { runEnrichmentSweep, SWEEP_BATCH_SIZE } = await import('./enrichment-sweep.js');

/** N queue records, ids `p0`…`p{n-1}`. */
const records = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));

beforeEach(() => {
    vi.clearAllMocks();
    listByAiStatus.mockResolvedValue([]);
    runReplyEnrichment.mockResolvedValue({ status: 'scored' });
});

describe('runEnrichmentSweep', () => {
    it('claims the pending queue and attempts every record', async () => {
        listByAiStatus.mockResolvedValue(records(3));

        const result = await runEnrichmentSweep();

        expect(listByAiStatus).toHaveBeenCalledWith('pending', SWEEP_BATCH_SIZE);
        expect(runReplyEnrichment).toHaveBeenCalledTimes(3);
        expect(result.examined).toBe(3);
        expect(result.scored).toBe(3);
    });

    it('is a no-op when nothing is pending', async () => {
        const result = await runEnrichmentSweep();

        expect(runReplyEnrichment).not.toHaveBeenCalled();
        expect(result).toMatchObject({ examined: 0, scored: 0, errors: 0 });
    });

    it('tallies each outcome kind separately', async () => {
        listByAiStatus.mockResolvedValue(records(5));
        runReplyEnrichment
            .mockResolvedValueOnce({ status: 'scored' })
            .mockResolvedValueOnce({ status: 'pending' })
            .mockResolvedValueOnce({ status: 'unavailable', reason: 'skipped' })
            .mockResolvedValueOnce({ status: 'error', message: 'boom' })
            .mockResolvedValueOnce({ status: 'not-configured' });

        const result = await runEnrichmentSweep();

        expect(result).toMatchObject({
            examined: 5,
            scored: 1,
            stillPending: 1,
            unavailable: 1,
            errors: 1,
            notConfigured: 1,
        });
    });

    it('counts an already-complete race separately from work it actually did', async () => {
        // Another trigger (the create seam, or an overlapping pass) got there
        // first. Not an error — the queue is eventually consistent by design —
        // but folding it into `scored` would make the counter an operator uses
        // to spot a stuck pipeline overstate success.
        listByAiStatus.mockResolvedValue(records(1));
        runReplyEnrichment.mockResolvedValue({ status: 'already-complete' });

        const result = await runEnrichmentSweep();

        expect(result).toMatchObject({ alreadyComplete: 1, scored: 0, errors: 0 });
    });

    // The property the whole sweep exists for: one bad record must not strand
    // the rest of the batch. Without containment a single throw would abort the
    // pass, and every reply behind it would stay pending with nothing to notice.
    it('contains a thrown attempt and still processes the rest of the batch', async () => {
        listByAiStatus.mockResolvedValue(records(3));
        runReplyEnrichment
            .mockResolvedValueOnce({ status: 'scored' })
            .mockRejectedValueOnce(new Error('firestore exploded'))
            .mockResolvedValueOnce({ status: 'scored' });

        const result = await runEnrichmentSweep({ concurrency: 1 });

        expect(runReplyEnrichment).toHaveBeenCalledTimes(3);
        expect(result).toMatchObject({ examined: 3, scored: 2, errors: 1 });
    });

    it('respects the concurrency ceiling', async () => {
        listByAiStatus.mockResolvedValue(records(10));

        let inFlight = 0;
        let peak = 0;
        runReplyEnrichment.mockImplementation(async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((r) => setTimeout(r, 1));
            inFlight--;
            return { status: 'scored' };
        });

        await runEnrichmentSweep({ concurrency: 3 });

        expect(peak).toBeLessThanOrEqual(3);
        expect(runReplyEnrichment).toHaveBeenCalledTimes(10);
    });

    it('honours an operator-supplied limit', async () => {
        listByAiStatus.mockResolvedValue(records(2));

        await runEnrichmentSweep({ limit: 7 });

        expect(listByAiStatus).toHaveBeenCalledWith('pending', 7);
    });

    it('passes an injected scorer through to each attempt', async () => {
        listByAiStatus.mockResolvedValue(records(1));
        const scorer = { score: vi.fn() };

        await runEnrichmentSweep({ scorer });

        expect(runReplyEnrichment).toHaveBeenCalledWith('p0', expect.objectContaining({ scorer }));
    });
});
