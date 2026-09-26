import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    activeReplyScorer,
    geminiReplyScorer,
    scoringConfigured,
    workersAiReplyScorer,
} from './reply-scorer.js';
import { bindWorkersAi, setWorkersAiForTest } from './workers-ai.js';

const scoreJson = {
    sentiment: 'Positive',
    energyLevel: 'High',
    engagementScore: 14,
    tags: ['music', 'music', ''],
    summary: 'Loved the episode',
};

function fakeAi(output: unknown) {
    return { run: vi.fn().mockResolvedValue(output) };
}

beforeEach(() => {
    setWorkersAiForTest(undefined);
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('REPLY_SCORER', '');
    vi.stubEnv('WORKERS_AI_MODEL', '');
});

afterEach(() => {
    setWorkersAiForTest(undefined);
    vi.unstubAllEnvs();
});

describe('activeReplyScorer', () => {
    it('is undefined when nothing is configured', () => {
        expect(activeReplyScorer()).toBeUndefined();
        expect(scoringConfigured()).toBe(false);
    });

    it('prefers the Workers AI binding when it is bound', () => {
        vi.stubEnv('GEMINI_API_KEY', 'key');
        setWorkersAiForTest(fakeAi({}));
        expect(activeReplyScorer()).toBe(workersAiReplyScorer);
    });

    it('falls back to Gemini when only its key is set', () => {
        vi.stubEnv('GEMINI_API_KEY', 'key');
        expect(activeReplyScorer()).toBe(geminiReplyScorer);
    });

    it('honours an explicit REPLY_SCORER and never silently swaps providers', () => {
        vi.stubEnv('REPLY_SCORER', 'gemini');
        setWorkersAiForTest(fakeAi({}));
        expect(activeReplyScorer()).toBeUndefined();

        vi.stubEnv('GEMINI_API_KEY', 'key');
        expect(activeReplyScorer()).toBe(geminiReplyScorer);
    });

    it('disables scoring for an unknown REPLY_SCORER', () => {
        vi.stubEnv('REPLY_SCORER', 'gpt');
        setWorkersAiForTest(fakeAi({}));
        expect(activeReplyScorer()).toBeUndefined();
    });
});

describe('bindWorkersAi', () => {
    it('ignores an env without a usable AI binding', () => {
        bindWorkersAi(undefined);
        bindWorkersAi({ AI: 'nope' });
        expect(activeReplyScorer()).toBeUndefined();
    });

    it('binds env.AI', () => {
        bindWorkersAi({ AI: fakeAi({}) });
        expect(activeReplyScorer()).toBe(workersAiReplyScorer);
    });
});

describe('workersAiReplyScorer', () => {
    it('throws rather than scoring when the binding is missing', async () => {
        await expect(workersAiReplyScorer.score('hi')).rejects.toThrow(/not bound/);
    });

    it('sends the transcript to the default model in JSON mode', async () => {
        const ai = fakeAi({ response: JSON.stringify(scoreJson) });
        setWorkersAiForTest(ai);

        await workersAiReplyScorer.score('hello there');

        const [model, inputs] = ai.run.mock.calls[0];
        expect(model).toBe('@cf/google/gemma-4-26b-a4b-it');
        expect(inputs.response_format).toEqual({ type: 'json_object' });
        expect(inputs.messages[0].content).toContain('<transcript>\nhello there\n</transcript>');
    });

    it('uses WORKERS_AI_MODEL when set', async () => {
        vi.stubEnv('WORKERS_AI_MODEL', '@cf/zai-org/glm-4.7-flash');
        const ai = fakeAi({ response: JSON.stringify(scoreJson) });
        setWorkersAiForTest(ai);
        await workersAiReplyScorer.score('x');
        expect(ai.run.mock.calls[0][0]).toBe('@cf/zai-org/glm-4.7-flash');
    });

    it.each([
        ['a JSON string in `response`', { response: JSON.stringify(scoreJson) }],
        ['an object in `response`', { response: scoreJson }],
        ['OpenAI-style choices', { choices: [{ message: { content: JSON.stringify(scoreJson) } }] }],
    ])('sanitizes %s', async (_label, output) => {
        setWorkersAiForTest(fakeAi(output));
        expect(await workersAiReplyScorer.score('x')).toEqual({
            sentiment: 'Positive',
            energyLevel: 'High',
            engagementScore: 10,
            tags: ['music'],
            summary: 'Loved the episode',
        });
    });

    it('throws on an unrecognised output shape', async () => {
        setWorkersAiForTest(fakeAi({ result: 'nope' }));
        await expect(workersAiReplyScorer.score('x')).rejects.toThrow(/Workers AI/);
    });

    it('throws on non-JSON text', async () => {
        setWorkersAiForTest(fakeAi({ response: 'not json' }));
        await expect(workersAiReplyScorer.score('x')).rejects.toThrow(/Invalid response format/);
    });
});
