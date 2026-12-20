import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk, makeAntiphonyPost, makeAntiphonyReply } from '../../../testing/factories.js';

/**
 * `POST /api/v1/reports` — the public, anonymous report (`docs/moderation.md`).
 *
 * What carries weight: nothing is written unless the subject is a real prompt,
 * the reporter learns nothing about other reports, and an upstream failure is a
 * retryable error rather than a silent drop.
 */

const createContentReport = vi.fn();
const getAntiphonyPost = vi.fn();
const alertOperatorsOfReport = vi.fn();

vi.mock('../../../lib/report-alerts.js', () => ({
    alertOperatorsOfReport: (...args: unknown[]) => alertOperatorsOfReport(...args),
}));

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    createContentReport: (...args: unknown[]) => createContentReport(...args),
}));

vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: (...args: unknown[]) => getAntiphonyPost(...args),
}));

const { app } = await import('../../../app.js');

function post(body: unknown) {
    return app().request('/api/v1/reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

const valid = { subjectType: 'prompt', subjectId: 'p1', reason: 'spam' };

describe('POST /api/v1/reports', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('stores a report on a real prompt, with no session', async () => {
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyPost()));
        createContentReport.mockResolvedValueOnce('added');

        const res = await post({ ...valid, reason: 'rude', details: '  Slurs in the audio.  ' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { received: true } });
        expect(createContentReport).toHaveBeenCalledWith({
            subjectType: 'prompt',
            subjectId: 'p1',
            reason: 'rude',
            details: 'Slurs in the audio.',
        });
    });

    it('stores blank details as none', async () => {
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyPost()));
        createContentReport.mockResolvedValueOnce('added');

        await post({ ...valid, details: '   ' });

        expect(createContentReport).toHaveBeenCalledWith({ subjectType: 'prompt', subjectId: 'p1', reason: 'spam' });
    });

    it('answers the same when the subject is already at the cap', async () => {
        // The reporter must not learn how many others have reported it.
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyPost()));
        createContentReport.mockResolvedValueOnce('dropped');

        const res = await post(valid);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { received: true } });
    });

    it("alerts the operators on a prompt's first open report, and only then", async () => {
        getAntiphonyPost.mockResolvedValue(antiphonyOk(makeAntiphonyPost()));
        alertOperatorsOfReport.mockResolvedValue(undefined);

        createContentReport.mockResolvedValueOnce('opened');
        await post({ ...valid, reason: 'sexual' });
        expect(alertOperatorsOfReport).toHaveBeenCalledWith({ subjectId: 'p1', reason: 'sexual' });

        alertOperatorsOfReport.mockClear();
        createContentReport.mockResolvedValueOnce('added');
        await post(valid);
        createContentReport.mockResolvedValueOnce('dropped');
        await post(valid);
        expect(alertOperatorsOfReport).not.toHaveBeenCalled();
    });

    it('404s, writing nothing, when the id is not a post', async () => {
        getAntiphonyPost.mockResolvedValueOnce(antiphonyError(404));

        const res = await post(valid);

        expect(res.status).toBe(404);
        expect(createContentReport).not.toHaveBeenCalled();
    });

    it('404s, writing nothing, when the id is a reply rather than a prompt', async () => {
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyReply()));

        const res = await post(valid);

        expect(res.status).toBe(404);
        expect(createContentReport).not.toHaveBeenCalled();
    });

    it('503s, writing nothing, when Antiphony does not answer', async () => {
        getAntiphonyPost.mockResolvedValueOnce(antiphonyError(502));

        const res = await post(valid);

        expect(res.status).toBe(503);
        expect(createContentReport).not.toHaveBeenCalled();
    });

    it.each([
        ['an unknown reason', { ...valid, reason: 'boring' }],
        ['an unknown subject type', { ...valid, subjectType: 'reply' }],
        ['details over the limit', { ...valid, details: 'x'.repeat(1001) }],
        ['an extra field', { ...valid, reporterEmail: 'a@example.com' }],
        ['no subject id', { subjectType: 'prompt', reason: 'spam' }],
    ])('400s on %s', async (_label, body) => {
        const res = await post(body);

        expect(res.status).toBe(400);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(createContentReport).not.toHaveBeenCalled();
    });
});
