import { describe, it, expect } from 'vitest';
import type { MergedPerson } from '@vox-pop/shared/types/people';
import type { ContactRow, CrmEnrichmentRow } from '@/db';
import {
    applyNotesPatch,
    filterPersonRows,
    indexDeviceContacts,
    matchDeviceContact,
    parseTags,
    personAvatarUri,
    personPhone,
    personReplyAuthorUids,
    PersonNotesPatchSchema,
    PersonNotesSchema,
    phoneDigits,
    relationshipLabel,
    relationshipLabelOrEmpty,
    sortPersonRows,
    toPersonNotes,
    toPersonRows,
} from './people-wire';

/**
 * The device⇄backend join is the whole of the Relationships tab's coexistence
 * story (see the module header): get it wrong and either a known caller loses
 * their name, or the address book's name overrides a label the user typed in the
 * CRM. Both are silent, so both are pinned here.
 *
 * The shared half — label precedence, comparator, merge collapse — is covered in
 * `packages/shared/types/people.test.ts`. What this file covers is the mobile
 * rung on top of it.
 */

function person(overrides: Partial<MergedPerson> & { id?: string } = {}): MergedPerson {
    const { id = 'p-1', ...rest } = overrides;
    return {
        profile: { id },
        totalReplies: 1,
        firstReplyAt: '2026-01-01T00:00:00.000Z',
        lastReplyDate: '2026-01-01T00:00:00.000Z',
        aliasUids: [],
        ...rest,
    };
}

function contact(overrides: Partial<ContactRow> = {}): ContactRow {
    return {
        id: 'c-1',
        name: 'Mum',
        phone_e164: '+15551234567',
        phone_hash: null,
        avatar_uri: null,
        lifecycle_status: 'active',
        last_interaction_ts: null,
        cadence_days: null,
        relationship_score: null,
        // Device-canonical annotations (migrations v5/v6). Null on every fixture
        // here: this suite is about the people join, and a contact that reaches
        // it has resolved to an account, which is the state that empties them.
        notes: null,
        tags: null,
        target_uid: null,
        updated_at: 0,
        ...overrides,
    };
}

describe('phoneDigits', () => {
    it('reduces punctuation differences to the same key', () => {
        expect(phoneDigits('+1 (555) 123-4567')).toBe('15551234567');
        expect(phoneDigits('+15551234567')).toBe('15551234567');
        expect(phoneDigits(null)).toBe('');
    });

    it('does NOT equate a number missing its country code', () => {
        // Deliberate — see `matchDeviceContact`. Ten digits are ambiguous across
        // countries, and a wrong match puts someone else's name on a voicemail.
        expect(phoneDigits('(555) 123-4567')).not.toBe(phoneDigits('+15551234567'));
    });
});

describe('matchDeviceContact', () => {
    it('matches a caller to their address-book entry by number', () => {
        const index = indexDeviceContacts([contact()]);
        const match = matchDeviceContact(person({ phoneNumber: '+15551234567' }), index);
        expect(match?.name).toBe('Mum');
    });

    it('tolerates punctuation and a missing +', () => {
        const index = indexDeviceContacts([contact({ phone_e164: '1 (555) 123-4567' })]);
        expect(matchDeviceContact(person({ phoneNumber: '+15551234567' }), index)).not.toBeNull();
    });

    it('does not match a contact stored without its country code', () => {
        // A miss here costs a name; a guess would cost the WRONG name. The
        // on-device E.164 normalization in the § 7 import is what closes this.
        const index = indexDeviceContacts([contact({ phone_e164: '555-123-4567' })]);
        expect(matchDeviceContact(person({ phoneNumber: '+15551234567' }), index)).toBeNull();
    });

    it('prefers an explicit target_uid resolution over a number match', () => {
        const index = indexDeviceContacts([
            contact({ id: 'by-phone', name: 'Wrong', phone_e164: '+15551234567' }),
            contact({ id: 'by-uid', name: 'Right', phone_e164: '+15559999999', target_uid: 'p-1' }),
        ]);
        const match = matchDeviceContact(person({ id: 'p-1', phoneNumber: '+15551234567' }), index);
        expect(match?.name).toBe('Right');
    });

    it("finds a merged identity's contact", () => {
        const index = indexDeviceContacts([contact({ target_uid: 'alt', name: 'Dad' })]);
        const match = matchDeviceContact(person({ id: 'p-1', aliasUids: ['alt'] }), index);
        expect(match?.name).toBe('Dad');
    });

    it('returns null for a person the device has never heard of', () => {
        const index = indexDeviceContacts([contact()]);
        expect(matchDeviceContact(person({ phoneNumber: '+15550000000' }), index)).toBeNull();
        // An atproto replier carries no phone at all — the case the discovery
        // directory (spec § 7) exists to close.
        expect(matchDeviceContact(person({ id: 'atp' }), index)).toBeNull();
    });
});

describe('relationshipLabel', () => {
    const row = (p: Partial<MergedPerson>, c: ContactRow | null) => ({
        person: person(p),
        device: c,
    });

    it("prefers the viewer's CRM label over the address-book name", () => {
        // Otherwise editing the name field on the person screen would appear to
        // do nothing for anyone already in the address book.
        expect(
            relationshipLabel(row({ viewerDisplayName: 'The Landlord' }, contact({ name: 'Mum' }))),
        ).toBe('The Landlord');
    });

    it("prefers the address-book name over the target's own profile name", () => {
        expect(
            relationshipLabel(
                row({ profile: { id: 'p-1', displayName: 'A. Smith', handle: 'asmith' } }, contact()),
            ),
        ).toBe('Mum');
    });

    it('falls through to the shared precedence with no device match', () => {
        expect(relationshipLabel(row({ profile: { id: 'p-1', handle: 'asmith' } }, null))).toBe(
            'asmith',
        );
        expect(relationshipLabel(row({}, null))).toBe('Anonymous');
    });

    it('ignores a whitespace-only contact name', () => {
        expect(relationshipLabel(row({}, contact({ name: '   ' })))).toBe('Anonymous');
    });

    it('reports no label as empty for sorting and search', () => {
        expect(relationshipLabelOrEmpty(row({}, null))).toBe('');
        expect(relationshipLabelOrEmpty(row({}, contact()))).toBe('Mum');
    });
});

describe('toPersonRows', () => {
    it('joins every person against the address book once', () => {
        const rows = toPersonRows(
            [person({ id: 'p-1', phoneNumber: '+15551234567' }), person({ id: 'p-2' })],
            [contact()],
        );
        expect(rows.map((row) => relationshipLabel(row))).toEqual(['Mum', 'Anonymous']);
        // The unmatched person still gets a row — the list is the audience, not
        // the intersection of the audience and the address book.
        expect(rows).toHaveLength(2);
    });
});

describe('personPhone / personAvatarUri / personReplyAuthorUids', () => {
    it('falls back to the device number when the backend has none', () => {
        expect(personPhone({ person: person(), device: contact() })).toBe('+15551234567');
        expect(personPhone({ person: person(), device: null })).toBeNull();
    });

    it('prefers the local avatar the user chose', () => {
        const row = {
            person: person({ profile: { id: 'p-1', avatarUrl: 'https://cdn/remote.jpg' } }),
            device: contact({ avatar_uri: 'file:///local.jpg' }),
        };
        expect(personAvatarUri(row)).toBe('file:///local.jpg');
        expect(personAvatarUri({ ...row, device: null })).toBe('https://cdn/remote.jpg');
    });

    it('lists every author uid a merged person replies under', () => {
        expect(
            personReplyAuthorUids({
                person: person({ id: 'p-1', aliasUids: ['alt-1', 'alt-2'] }),
                device: null,
            }),
        ).toEqual(['p-1', 'alt-1', 'alt-2']);
    });
});

describe('sortPersonRows', () => {
    const rows = [
        { person: person({ id: 'a', totalReplies: 1, lastReplyDate: '2026-06-01T00:00:00.000Z' }), device: contact({ name: 'Zoe' }) },
        { person: person({ id: 'b', totalReplies: 9, lastReplyDate: '2026-01-01T00:00:00.000Z' }), device: contact({ name: 'Alice' }) },
    ];

    it('sorts by the label as rendered, device name included', () => {
        expect(sortPersonRows(rows, 'name').map((r) => relationshipLabel(r))).toEqual([
            'Alice',
            'Zoe',
        ]);
    });

    it('sorts by recency and by reply count', () => {
        expect(sortPersonRows(rows, 'recent').map((r) => r.person.profile.id)).toEqual(['a', 'b']);
        expect(sortPersonRows(rows, 'replies').map((r) => r.person.profile.id)).toEqual(['b', 'a']);
    });
});

describe('filterPersonRows', () => {
    const rows = [
        { person: person({ id: 'a', phoneNumber: '+15551234567' }), device: contact({ name: 'Mum' }) },
        { person: person({ id: 'b', profile: { id: 'b', handle: 'bob.bsky.social' } }), device: null },
    ];

    it('matches the device name, which is the only name on screen', () => {
        expect(filterPersonRows(rows, 'mum').map((r) => r.person.profile.id)).toEqual(['a']);
    });

    it('matches a phone number and a handle', () => {
        expect(filterPersonRows(rows, '5551234').map((r) => r.person.profile.id)).toEqual(['a']);
        expect(filterPersonRows(rows, 'bsky').map((r) => r.person.profile.id)).toEqual(['b']);
    });

    it('returns everything for a blank query', () => {
        expect(filterPersonRows(rows, '  ')).toHaveLength(2);
    });
});

describe('wire schemas', () => {
    it('fills the notes defaults the endpoint promises', () => {
        expect(PersonNotesSchema.parse({})).toEqual({ notes: '', tags: [], displayName: '' });
    });

    it('rejects a patch the server would 400 on, before it is queued', () => {
        expect(PersonNotesPatchSchema.safeParse({ notes: 'x'.repeat(10_001) }).success).toBe(false);
        expect(PersonNotesPatchSchema.safeParse({ tags: ['x'.repeat(65)] }).success).toBe(false);
        expect(PersonNotesPatchSchema.safeParse({ displayName: 'x'.repeat(121) }).success).toBe(false);
    });

    it('rejects an empty patch — a write that changes nothing lost its edit', () => {
        expect(PersonNotesPatchSchema.safeParse({}).success).toBe(false);
    });

    it('accepts clearing the label with an empty string', () => {
        expect(PersonNotesPatchSchema.safeParse({ displayName: '' }).success).toBe(true);
    });
});

describe('mirror projection', () => {
    const mirror = (overrides: Partial<CrmEnrichmentRow> = {}): CrmEnrichmentRow => ({
        target_uid: 'p-1',
        notes: null,
        tags: null,
        display_name: null,
        lifecycle_status: null,
        relationship_score: null,
        cadence_days: null,
        last_interaction_ts: null,
        updated_at: 0,
        ...overrides,
    });

    it('projects a mirror row, treating NULL as empty', () => {
        expect(toPersonNotes(mirror())).toEqual({ notes: '', tags: [], displayName: '' });
        expect(toPersonNotes(null)).toBeNull();
    });

    it('parses stored tags tolerantly rather than throwing inside a render', () => {
        expect(parseTags('["a","b"]')).toEqual(['a', 'b']);
        expect(parseTags('not json')).toEqual([]);
        expect(parseTags('{"a":1}')).toEqual([]);
        expect(parseTags('["a",7,null]')).toEqual(['a']);
        expect(parseTags(null)).toEqual([]);
    });

    it('applies a merge-write patch without clearing the untouched fields', () => {
        const current = { notes: 'call back', tags: ['family'], displayName: 'Mum' };
        expect(applyNotesPatch(current, { notes: 'called' })).toEqual({
            notes: 'called',
            tags: ['family'],
            displayName: 'Mum',
        });
        expect(applyNotesPatch(current, { displayName: '' }).displayName).toBe('');
    });
});
