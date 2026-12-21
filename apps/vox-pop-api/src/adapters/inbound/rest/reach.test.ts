import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk, makeAntiphonyPost, makeAntiphonyReply } from '../../../testing/factories.js';

/**
 * `POST /api/v1/reach` — the public audience-reach beacon
 * (`specs/prompt-reach-analytics.md` phase 1).
 *
 * The cases that carry weight are the ones about the bump-then-verify ordering.
 * This route is unauthenticated, so `promptId` is an attacker-controlled string
 * and the *insert* has to be gated on the post existing — while the common path
 * (every view after the first) must not pay an upstream round trip for that.
 */

const bumpPromptReach = vi.fn();
const startPromptReach = vi.fn();
const getAntiphonyPost = vi.fn();

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    bumpPromptReach: (id: string, kind: string) => bumpPromptReach(id, kind),
    startPromptReach: (id: string, kind: string) => startPromptReach(id, kind),
    getOrgPromptOwnership: async () => null,
    getOrgRemoteReply: async () => null,
}));

vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: (...args: unknown[]) => getAntiphonyPost(...args),
}));

const { app } = await import('../../../app.js');

function post(body: unknown) {
    return app().request('/api/v1/reach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('POST /api/v1/reach', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('counts a view against an existing row without calling Antiphony', async () => {
        // The common path. A prompt being viewed for the tenth time must not
        // cost an upstream round trip.
        bumpPromptReach.mockResolvedValueOnce(true);

        const res = await post({ promptId: 'p1', kind: 'view' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { recorded: true } });
        expect(bumpPromptReach).toHaveBeenCalledWith('p1', 'view');
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(startPromptReach).not.toHaveBeenCalled();
    });

    it('verifies the post before creating a row for a first view', async () => {
        bumpPromptReach.mockResolvedValueOnce(false);
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyPost()));

        const res = await post({ promptId: 'p1', kind: 'view' });

        expect(await res.json()).toEqual({ success: true, data: { recorded: true } });
        expect(startPromptReach).toHaveBeenCalledWith('p1', 'view');
    });

    it('writes nothing for a post id that does not exist', async () => {
        // The reason the route is shaped this way: without it, anyone could
        // create unbounded rows in `prompt_app_state` keyed by any string.
        bumpPromptReach.mockResolvedValueOnce(false);
        getAntiphonyPost.mockResolvedValueOnce(antiphonyError(404));

        const res = await post({ promptId: 'made-up', kind: 'view' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { recorded: false } });
        expect(startPromptReach).not.toHaveBeenCalled();
    });

    it('writes nothing when the id names a reply rather than a prompt', async () => {
        bumpPromptReach.mockResolvedValueOnce(false);
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyReply()));

        expect(await (await post({ promptId: 'r1', kind: 'view' })).json()).toEqual({
            success: true,
            data: { recorded: false },
        });
        expect(startPromptReach).not.toHaveBeenCalled();
    });

    it('answers 200, not 404, for an unknown id', async () => {
        // Two reasons, both deliberate: a public beacon must not confirm which
        // post ids exist, and a fire-and-forget client cannot act on an error
        // anyway — handing it one only produces console noise on a page whose
        // job is to load fast.
        bumpPromptReach.mockResolvedValueOnce(false);
        getAntiphonyPost.mockResolvedValueOnce(antiphonyError(404));

        expect((await post({ promptId: 'made-up', kind: 'view' })).status).toBe(200);
    });

    it('does not fail the request when the counter write throws', async () => {
        bumpPromptReach.mockResolvedValueOnce(false);
        getAntiphonyPost.mockResolvedValueOnce(antiphonyOk(makeAntiphonyPost()));
        startPromptReach.mockRejectedValueOnce(new Error('neon is down'));

        const res = await post({ promptId: 'p1', kind: 'view' });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { recorded: false } });
    });

    it('records a listen against the listen counter', async () => {
        bumpPromptReach.mockResolvedValueOnce(true);
        await post({ promptId: 'p1', kind: 'listen' });
        expect(bumpPromptReach).toHaveBeenCalledWith('p1', 'listen');
    });

    it('rejects a kind it does not know', async () => {
        const res = await post({ promptId: 'p1', kind: 'scrolled-past' });
        expect(res.status).toBe(400);
        expect(bumpPromptReach).not.toHaveBeenCalled();
    });

    it('rejects a missing promptId', async () => {
        expect((await post({ kind: 'view' })).status).toBe(400);
        expect(bumpPromptReach).not.toHaveBeenCalled();
    });
});
