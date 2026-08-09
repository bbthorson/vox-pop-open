import { describe, expect, it } from 'vitest';
import {
    ANONYMOUS_PERSON_LABEL,
    collapsePeopleByMergeMap,
    comparePeopleBy,
    matchesPersonQuery,
    personLabel,
    personLabelOrEmpty,
    resolvePrimary,
    type PeopleSortKey,
} from './people';
import type { EnrichedReplier } from './views';

/**
 * The label precedence, the sort order and the merge collapse are all applied
 * from several places at once (list row, detail header, sort, search — and now
 * from two apps), so they are pinned here rather than in any one component's
 * test. `apps/web/src/lib/person-label.test.ts` covers the same precedence
 * through its re-export, which is deliberate: it is the test that was already
 * guarding the behaviour when it lived there.
 */

interface PersonOverrides {
    id?: string;
    viewerDisplayName?: string;
    phoneNumber?: string;
    displayName?: string | null;
    handle?: string | null;
    totalReplies?: number;
    firstReplyAt?: string;
    lastReplyDate?: string;
}

function person(overrides: PersonOverrides = {}): EnrichedReplier {
    const {
        id = 'p-1',
        handle,
        displayName,
        totalReplies = 1,
        firstReplyAt = '2026-01-01T00:00:00.000Z',
        lastReplyDate = '2026-01-01T00:00:00.000Z',
        ...rest
    } = overrides;
    return {
        profile: { id, handle, displayName },
        totalReplies,
        firstReplyAt,
        lastReplyDate,
        ...rest,
    };
}

describe('personLabel', () => {
    it("prefers the viewer's own label over everything else", () => {
        expect(
            personLabel(person({ viewerDisplayName: 'Mum', displayName: 'Alice', handle: 'alice' })),
        ).toBe('Mum');
    });

    it('falls back through profile displayName, then handle, then Anonymous', () => {
        expect(personLabel(person({ displayName: 'Alice', handle: 'alice' }))).toBe('Alice');
        expect(personLabel(person({ handle: 'alice' }))).toBe('alice');
        expect(personLabel(person())).toBe(ANONYMOUS_PERSON_LABEL);
    });

    it('treats the empty handle a caller-ID voicemail mints as no handle', () => {
        expect(personLabel(person({ handle: '' }))).toBe(ANONYMOUS_PERSON_LABEL);
    });

    it('reports no label as empty for sorting and search', () => {
        expect(personLabelOrEmpty(person())).toBe('');
        expect(personLabelOrEmpty(person({ handle: 'alice' }))).toBe('alice');
    });
});

describe('comparePeopleBy', () => {
    const fields = (label: string, totalReplies: number, lastReplyDate: string) => ({
        label,
        totalReplies,
        lastReplyDate,
    });

    function order(sortBy: PeopleSortKey, list: ReturnType<typeof fields>[]): string[] {
        return [...list].sort((a, b) => comparePeopleBy(sortBy, a, b)).map((f) => f.label || '∅');
    }

    it('orders by most recent reply', () => {
        expect(
            order('recent', [
                fields('old', 1, '2026-01-01T00:00:00.000Z'),
                fields('new', 1, '2026-06-01T00:00:00.000Z'),
            ]),
        ).toEqual(['new', 'old']);
    });

    it('orders by reply count', () => {
        expect(
            order('replies', [
                fields('quiet', 2, '2026-01-01T00:00:00.000Z'),
                fields('loud', 9, '2026-01-01T00:00:00.000Z'),
            ]),
        ).toEqual(['loud', 'quiet']);
    });

    it('sorts unnamed people last rather than first on the empty string', () => {
        expect(
            order('name', [
                fields('', 1, '2026-01-01T00:00:00.000Z'),
                fields('Zoe', 1, '2026-01-01T00:00:00.000Z'),
                fields('Alice', 1, '2026-01-01T00:00:00.000Z'),
            ]),
        ).toEqual(['Alice', 'Zoe', '∅']);
    });

    it('sorts an unparseable date to the bottom instead of poisoning the order', () => {
        expect(
            order('recent', [
                fields('broken', 1, 'not-a-date'),
                fields('fine', 1, '2026-01-01T00:00:00.000Z'),
            ]),
        ).toEqual(['fine', 'broken']);
    });
});

describe('matchesPersonQuery', () => {
    it('matches the label case-insensitively and the phone number', () => {
        const fields = { label: 'Alice Smith', phoneNumber: '+15551234567' };
        expect(matchesPersonQuery('alice', fields)).toBe(true);
        expect(matchesPersonQuery('5551234', fields)).toBe(true);
        expect(matchesPersonQuery('bob', fields)).toBe(false);
    });

    it('matches everything on a blank or whitespace query', () => {
        expect(matchesPersonQuery('   ', { label: '' })).toBe(true);
    });
});

describe('collapsePeopleByMergeMap', () => {
    it('passes the list through untouched when nothing is merged', () => {
        const list = [person({ id: 'a' }), person({ id: 'b' })];
        expect(collapsePeopleByMergeMap(list, {})).toEqual([
            { ...list[0], aliasUids: [] },
            { ...list[1], aliasUids: [] },
        ]);
    });

    it('folds an alias into its primary and recombines the rollups', () => {
        const collapsed = collapsePeopleByMergeMap(
            [
                person({
                    id: 'primary',
                    handle: 'alice',
                    totalReplies: 3,
                    firstReplyAt: '2026-03-01T00:00:00.000Z',
                    lastReplyDate: '2026-03-05T00:00:00.000Z',
                }),
                person({
                    id: 'alt',
                    phoneNumber: '+15551234567',
                    totalReplies: 2,
                    firstReplyAt: '2026-01-01T00:00:00.000Z',
                    lastReplyDate: '2026-06-01T00:00:00.000Z',
                }),
            ],
            { primary: ['uid:alt'] },
        );

        expect(collapsed).toHaveLength(1);
        expect(collapsed[0]!.profile.id).toBe('primary');
        expect(collapsed[0]!.aliasUids).toEqual(['alt']);
        expect(collapsed[0]!.totalReplies).toBe(5);
        expect(collapsed[0]!.firstReplyAt).toBe('2026-01-01T00:00:00.000Z');
        expect(collapsed[0]!.lastReplyDate).toBe('2026-06-01T00:00:00.000Z');
        // The merged identity's phone fills the primary's gap.
        expect(collapsed[0]!.phoneNumber).toBe('+15551234567');
    });

    it('ignores non-uid alias schemes', () => {
        const collapsed = collapsePeopleByMergeMap(
            [person({ id: 'a' }), person({ id: 'b' })],
            { a: ['tel:+15551234567', 'handle:bob.bsky.social'] },
        );
        expect(collapsed).toHaveLength(2);
        expect(collapsed[0]!.aliasUids).toEqual([]);
    });

    it('follows a chain of merges to a single row', () => {
        const collapsed = collapsePeopleByMergeMap(
            [person({ id: 'a' }), person({ id: 'b' }), person({ id: 'c' })],
            { a: ['uid:b'], b: ['uid:c'] },
        );
        expect(collapsed).toHaveLength(1);
        expect(collapsed[0]!.profile.id).toBe('a');
        expect(collapsed[0]!.aliasUids.sort()).toEqual(['b', 'c']);
    });

    it('keeps an alias uid that has no row of its own, for per-author lookups', () => {
        const collapsed = collapsePeopleByMergeMap([person({ id: 'a' })], { a: ['uid:deleted'] });
        expect(collapsed[0]!.aliasUids).toEqual(['deleted']);
    });

    it('represents a group by its busiest member when the primary has no row', () => {
        const collapsed = collapsePeopleByMergeMap(
            [
                person({ id: 'quiet', handle: 'quiet', totalReplies: 1 }),
                person({ id: 'loud', handle: 'loud', totalReplies: 8 }),
            ],
            { gone: ['uid:quiet', 'uid:loud'] },
        );
        expect(collapsed).toHaveLength(1);
        expect(collapsed[0]!.profile.id).toBe('loud');
        expect(collapsed[0]!.aliasUids.sort()).toEqual(['gone', 'quiet']);
    });

    it('terminates on a cyclic alias chain', () => {
        const collapsed = collapsePeopleByMergeMap(
            [person({ id: 'a' }), person({ id: 'b' })],
            { a: ['uid:b'], b: ['uid:a'] },
        );
        expect(collapsed).toHaveLength(1);
    });
});

describe('resolvePrimary', () => {
    it('walks to the root of the chain', () => {
        const map = new Map([
            ['c', 'b'],
            ['b', 'a'],
        ]);
        expect(resolvePrimary('c', map)).toBe('a');
        expect(resolvePrimary('a', map)).toBe('a');
    });
});
