import { describe, it, expect } from 'vitest';
import {
    DEFAULT_PROMPT_SORT,
    DEFAULT_PROMPT_STATUS,
    PROMPT_SORT_OPTIONS,
    PROMPT_STATUS_OPTIONS,
    comparePromptsBy,
    matchesPromptQuery,
    matchesPromptStatus,
    promptSortFromParam,
    promptStatusFromParam,
} from './prompts';

describe('PROMPT_SORT_OPTIONS', () => {
    it('has a unique value per option and a label for each', () => {
        const values = PROMPT_SORT_OPTIONS.map((o) => o.value);
        expect(new Set(values).size).toBe(values.length);
        for (const o of PROMPT_SORT_OPTIONS) expect(o.label.length).toBeGreaterThan(0);
    });

    it('offers the engagement sort now that the rollup populates it', () => {
        expect(PROMPT_SORT_OPTIONS.map((o) => o.value)).toContain('engagement');
    });

    it('defaults to an option that exists', () => {
        expect(PROMPT_SORT_OPTIONS.some((o) => o.value === DEFAULT_PROMPT_SORT)).toBe(true);
        expect(PROMPT_STATUS_OPTIONS.some((o) => o.value === DEFAULT_PROMPT_STATUS)).toBe(true);
    });
});

describe('comparePromptsBy', () => {
    it('sorts by engagement descending, with unscored prompts last', () => {
        const base = { createdAtMs: 0, replyCount: 0 };
        const sorted = [
            { ...base, id: 'none' },
            { ...base, id: 'low', avgEngagementScore: 1 },
            { ...base, id: 'null', avgEngagementScore: null },
            { ...base, id: 'high', avgEngagementScore: 8.5 },
        ].sort((a, b) => comparePromptsBy('engagement', a, b));
        expect(sorted.map((p) => p.id)).toEqual(['high', 'low', 'none', 'null']);
    });

    const older = { createdAtMs: 1_000, lastReplyAtMs: 1_000, replyCount: 1 };
    const newer = { createdAtMs: 9_000, lastReplyAtMs: 9_000, replyCount: 5 };

    it('orders newest-created first under `created`', () => {
        expect(comparePromptsBy('created', newer, older)).toBeLessThan(0);
    });

    it('orders most-replied first under `replies`', () => {
        expect(comparePromptsBy('replies', newer, older)).toBeLessThan(0);
    });

    it('orders most-recently-replied first under `lastReply`', () => {
        expect(comparePromptsBy('lastReply', newer, older)).toBeLessThan(0);
    });

    it('treats a prompt with no replies as oldest under `lastReply`', () => {
        const never = { createdAtMs: 9_999, replyCount: 0 };
        // Not `undefined - number = NaN`, which would make the comparator
        // inconsistent and the resulting order arbitrary.
        expect(comparePromptsBy('lastReply', older, never)).toBeLessThan(0);
    });
});

describe('matchesPromptStatus', () => {
    it.each([
        ['live', 'live', true],
        ['live', 'archived', false],
        ['archived', 'archived', true],
        ['archived', 'live', false],
        ['all', 'live', true],
        ['all', 'archived', true],
    ] as const)('filter=%s status=%s → %s', (filter, status, expected) => {
        expect(matchesPromptStatus(filter, status)).toBe(expected);
    });

    it.each(['live', 'archived', 'all'] as const)(
        'never surfaces a soft-deleted prompt under filter=%s',
        (filter) => {
            expect(matchesPromptStatus(filter, 'deleted')).toBe(false);
        },
    );
});

describe('matchesPromptQuery', () => {
    const prompt = { title: 'Banana bread', description: 'A question about sourdough' };

    it('matches the title, case-insensitively', () => {
        expect(matchesPromptQuery('BANANA', prompt)).toBe(true);
    });

    it('matches the description too', () => {
        // Title-only was the old rule; the description is where the context
        // that makes a prompt findable actually lives.
        expect(matchesPromptQuery('sourdough', prompt)).toBe(true);
    });

    it('does not match text in neither field', () => {
        expect(matchesPromptQuery('rye', prompt)).toBe(false);
    });

    it('matches everything on an empty or whitespace query', () => {
        expect(matchesPromptQuery('', prompt)).toBe(true);
        expect(matchesPromptQuery('   ', prompt)).toBe(true);
    });

    it('tolerates a missing title and a missing description', () => {
        expect(matchesPromptQuery('anything', {})).toBe(false);
        expect(matchesPromptQuery('', { title: null, description: null })).toBe(true);
    });
});

describe('URL param parsing', () => {
    it('round-trips every offered value', () => {
        for (const o of PROMPT_SORT_OPTIONS) expect(promptSortFromParam(o.value)).toBe(o.value);
        for (const o of PROMPT_STATUS_OPTIONS) expect(promptStatusFromParam(o.value)).toBe(o.value);
    });

    it.each([null, undefined, '', 'deleted', '../../etc/passwd'])(
        'falls back to the default for %s rather than throwing',
        (raw) => {
            // These come off a link. An unknown one is a list to render.
            expect(promptSortFromParam(raw)).toBe(DEFAULT_PROMPT_SORT);
            expect(promptStatusFromParam(raw)).toBe(DEFAULT_PROMPT_STATUS);
        },
    );
});
