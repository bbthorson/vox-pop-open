// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { personLabel, personLabelOrEmpty, ANONYMOUS_PERSON_LABEL } from './person-label';
import type { EnrichedReplier } from 'shared/types/views';

/**
 * The label precedence is the whole of Phase 1's user-visible behaviour, and
 * it's applied from four places (list row, detail header, sort, search). If it
 * drifts between them the same contact shows up under two names on one screen,
 * so it's pinned here rather than in any one component's test.
 */

interface PersonOverrides {
    viewerDisplayName?: string;
    phoneNumber?: string;
    profile?: Record<string, unknown>;
}

function person(overrides: PersonOverrides = {}) {
    const { profile, ...rest } = overrides;
    return {
        profile: { id: 'p-1', ...profile },
        totalReplies: 1,
        firstReplyAt: '2026-01-01T00:00:00.000Z',
        lastReplyDate: '2026-01-01T00:00:00.000Z',
        ...rest,
    } as unknown as EnrichedReplier;
}

describe('personLabel', () => {
    it("prefers the viewer's own label over everything else", () => {
        expect(
            personLabel(
                person({
                    viewerDisplayName: 'Jane from the meetup',
                    profile: { handle: 'jane.bsky.social', displayName: 'Jane Doe' },
                }),
            ),
        ).toBe('Jane from the meetup');
    });

    it('falls back to the profile name, then the handle', () => {
        expect(personLabel(person({ profile: { handle: 'jane.bsky.social', displayName: 'Jane Doe' } })))
            .toBe('Jane Doe');
        expect(personLabel(person({ profile: { handle: 'jane.bsky.social' } })))
            .toBe('jane.bsky.social');
    });

    it('falls back to Anonymous for an unnamed phone replier', () => {
        // The `ensureUserForPhone` shape: a real uid, empty handle, no name.
        // This is the row Phase 1 exists to let a creator fix.
        expect(personLabel(person({ profile: { handle: '' }, phoneNumber: '+15551234567' })))
            .toBe(ANONYMOUS_PERSON_LABEL);
    });

    it('treats a cleared label as no label', () => {
        // The API stores '' when a creator empties the field; it must fall
        // through rather than render as a blank name.
        expect(personLabel(person({ viewerDisplayName: '', profile: { handle: 'jane.bsky.social' } })))
            .toBe('jane.bsky.social');
    });
});

describe('personLabelOrEmpty', () => {
    it('returns empty rather than the placeholder', () => {
        // Sorting and search must not treat "Anonymous" as typed input —
        // otherwise every unnamed caller matches a search for "anon" and they
        // all sort together under A.
        expect(personLabelOrEmpty(person({ profile: { handle: '' } }))).toBe('');
        expect(personLabelOrEmpty(person({ viewerDisplayName: 'Jane' }))).toBe('Jane');
    });
});
