import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeReplyScorer, clefReplyScorer, scoringConfigured } from './reply-scorer.js';
import { bindWorkersAi, setWorkersAiForTest } from './workers-ai.js';

const clefOutput = {
    model: 'clef-flash',
    answers: {
        sentiment: { type: 'choice', choice: 'Positive', confidence: 0.9, probabilities: { Positive: 0.9 } },
        energyLevel: { type: 'choice', choice: 'High', confidence: 0.7, probabilities: { High: 0.7 } },
        engagement: { type: 'score', score: 6.6, confidence: 0.6, probabilities: {} },
    },
};

function fakeAi(output: unknown) {
    return { run: vi.fn().mockResolvedValue(output) };
}

beforeEach(() => {
    setWorkersAiForTest(undefined);
    vi.stubEnv('CLEF_MODEL', '');
});

afterEach(() => {
    setWorkersAiForTest(undefined);
    vi.unstubAllEnvs();
});

describe('activeReplyScorer', () => {
    it('is undefined when the AI binding is not bound', () => {
        expect(activeReplyScorer()).toBeUndefined();
        expect(scoringConfigured()).toBe(false);
    });

    it('is the Clef scorer once the binding is bound', () => {
        bindWorkersAi({ AI: fakeAi({}) });
        expect(activeReplyScorer()).toBe(clefReplyScorer);
    });

    it('ignores an env without a usable AI binding', () => {
        bindWorkersAi(undefined);
        bindWorkersAi({ AI: 'nope' });
        expect(activeReplyScorer()).toBeUndefined();
    });
});

describe('clefReplyScorer', () => {
    it('throws rather than scoring when the binding is missing', async () => {
        await expect(clefReplyScorer.score('hi')).rejects.toThrow(/not bound/);
    });

    it('asks clef-flash the three questions about the transcript', async () => {
        const ai = fakeAi(clefOutput);
        setWorkersAiForTest(ai);

        await clefReplyScorer.score('hello there');

        const [model, inputs] = ai.run.mock.calls[0];
        expect(model).toBe('@cf/cloudflare/clef-flash');
        expect(inputs.model).toBe('clef-flash');
        expect(inputs.state).toBe('hello there');
        expect(Object.keys(inputs.questions)).toEqual(['sentiment', 'energyLevel', 'engagement']);
        expect(inputs.questions.engagement.criteria).toHaveLength(10);
    });

    it('uses CLEF_MODEL when it names a Clef variant, and ignores anything else', async () => {
        const ai = fakeAi(clefOutput);
        setWorkersAiForTest(ai);

        vi.stubEnv('CLEF_MODEL', 'clef');
        await clefReplyScorer.score('x');
        expect(ai.run.mock.calls[0].slice(0, 1)).toEqual(['@cf/cloudflare/clef']);
        expect(ai.run.mock.calls[0][1].model).toBe('clef');

        vi.stubEnv('CLEF_MODEL', '@cf/google/gemma-4-26b-a4b-it');
        await clefReplyScorer.score('x');
        expect(ai.run.mock.calls[1][0]).toBe('@cf/cloudflare/clef-flash');
    });

    it('maps the answers onto the record fields, engagement index 0..9 → 1..10', async () => {
        setWorkersAiForTest(fakeAi(clefOutput));
        expect(await clefReplyScorer.score('x')).toEqual({
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 8,
        });
    });

    it('clamps engagement to 1..10', async () => {
        const at = (score: number) => ({
            answers: { ...clefOutput.answers, engagement: { type: 'score', score } },
        });
        setWorkersAiForTest(fakeAi(at(-3)));
        expect((await clefReplyScorer.score('x')).engagementScore).toBe(1);
        setWorkersAiForTest(fakeAi(at(42)));
        expect((await clefReplyScorer.score('x')).engagementScore).toBe(10);
    });

    it('drops one malformed answer without losing the others', async () => {
        setWorkersAiForTest(
            fakeAi({ answers: { ...clefOutput.answers, sentiment: { type: 'choice', choice: 'Ecstatic' } } }),
        );
        expect(await clefReplyScorer.score('x')).toEqual({
            sentiment: undefined,
            energyLevel: 'High',
            engagementScore: 8,
        });
    });

    it('throws when no answer is usable, so the reply stays retryable', async () => {
        setWorkersAiForTest(fakeAi({ answers: { sentiment: null, energyLevel: 1, engagement: 'x' } }));
        await expect(clefReplyScorer.score('x')).rejects.toThrow(/No usable answers/);
    });

    it('throws on an unrecognised output shape', async () => {
        setWorkersAiForTest(fakeAi({ response: '{"sentiment":"Positive"}' }));
        await expect(clefReplyScorer.score('x')).rejects.toThrow(/Clef/);
    });
});
