import { describe, it, expect } from 'vitest';
import {
    parsePromptDraft,
    PROMPT_DRAFT_TTL_MS,
    serializePromptDraft,
    type PromptDraft,
} from './prompt-draft';

const NOW = 1_770_000_000_000;

const DRAFT: PromptDraft = {
    uri: 'file:///cache/rec.m4a',
    durationMs: 12_500,
    title: 'What made you start?',
    description: 'Context for the question',
    idempotencyKey: 'draft-key-1',
    createdAt: NOW,
};

describe('parsePromptDraft', () => {
    it('round-trips a draft', () => {
        expect(parsePromptDraft(serializePromptDraft(DRAFT), NOW)).toEqual(DRAFT);
    });

    it('keeps the idempotency key across a restore', () => {
        // Re-minting it would let a resumed draft publish a second copy of a
        // post the previous run may already have created.
        const restored = parsePromptDraft(serializePromptDraft(DRAFT), NOW + 60_000);
        expect(restored?.idempotencyKey).toBe('draft-key-1');
    });

    it('defaults the optional text fields', () => {
        const raw = JSON.stringify({
            uri: 'file:///cache/rec.m4a',
            durationMs: 1000,
            idempotencyKey: 'k',
            createdAt: NOW,
        });
        expect(parsePromptDraft(raw, NOW)).toMatchObject({ title: '', description: '' });
    });

    it('returns null when there is nothing stored', () => {
        expect(parsePromptDraft(null, NOW)).toBeNull();
        expect(parsePromptDraft(undefined, NOW)).toBeNull();
        expect(parsePromptDraft('', NOW)).toBeNull();
    });

    it('returns null rather than throwing on corrupt JSON', () => {
        // A corrupt draft must not be able to stop the create screen opening.
        expect(parsePromptDraft('{not json', NOW)).toBeNull();
    });

    it('returns null on a shape from an older build', () => {
        expect(parsePromptDraft(JSON.stringify({ uri: 'file:///a.m4a' }), NOW)).toBeNull();
        expect(parsePromptDraft(JSON.stringify({ ...DRAFT, uri: '' }), NOW)).toBeNull();
        expect(parsePromptDraft(JSON.stringify([DRAFT]), NOW)).toBeNull();
    });

    it('drops a draft past its TTL', () => {
        // Its file has likely been reclaimed from the cache dir by now, and a
        // screen that looks like it has a recording is worse than a clean slate.
        expect(parsePromptDraft(serializePromptDraft(DRAFT), NOW + PROMPT_DRAFT_TTL_MS + 1)).toBeNull();
    });

    it('keeps a draft right at the TTL boundary', () => {
        expect(parsePromptDraft(serializePromptDraft(DRAFT), NOW + PROMPT_DRAFT_TTL_MS)).not.toBeNull();
    });
});
