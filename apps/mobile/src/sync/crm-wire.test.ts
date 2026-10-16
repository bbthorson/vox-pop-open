import { describe, it, expect } from 'vitest';
import { CRM_LIMITS, mergeNotes, mergeTags } from './crm-wire';

/**
 * The one-time introduction between a note written before a contact had a Vox
 * Pop account and whatever the server already held for the person they turned
 * out to be.
 *
 * Worth its own file because it is the only place in the engine where two
 * independently-authored texts collide, and the only correct answer is "keep
 * both" — every LWW rule elsewhere would delete one of them.
 */

describe('mergeNotes', () => {
    it('keeps both when the two sides were written independently', () => {
        // Neither is a revision of the other: they were authored in ignorance,
        // so picking one silently deletes something the user typed.
        expect(mergeNotes('met at the conference', 'plumber, quoted £400')).toBe(
            'met at the conference\n\nplumber, quoted £400',
        );
    });

    it('takes whichever side is the only one with anything in it', () => {
        expect(mergeNotes('', 'local only')).toBe('local only');
        expect(mergeNotes('server only', '')).toBe('server only');
        expect(mergeNotes('', '')).toBe('');
    });

    it('treats whitespace-only as empty', () => {
        expect(mergeNotes('   \n ', 'real note')).toBe('real note');
        expect(mergeNotes('real note', '\n\n')).toBe('real note');
    });

    it('does not append a note the other side already contains', () => {
        // The realistic way this fires: the contact resolved on a second device
        // that already pushed the same text. Without this, every note in the
        // address book doubles.
        expect(mergeNotes('plumber', 'plumber')).toBe('plumber');
    });

    it('is idempotent across a re-resolution', () => {
        // A merged note contains both sides, so meeting either one again must
        // not append it a second time.
        const merged = mergeNotes('server note', 'local note');
        expect(mergeNotes(merged, 'local note')).toBe(merged);
        expect(mergeNotes(merged, 'server note')).toBe(merged);
    });

    it('puts the server side first', () => {
        // The server's copy is the older of the two by construction — the local
        // note is the one that has been waiting for an account to attach to.
        expect(mergeNotes('older', 'newer')).toBe('older\n\nnewer');
    });

    it('trims each side before joining, so the separator is exactly one blank line', () => {
        expect(mergeNotes('  server  ', '\nlocal\n')).toBe('server\n\nlocal');
    });
});

describe('mergeTags', () => {
    it('unions both sides', () => {
        // Tags are a set, so unlike notes there is nothing to argue about —
        // neither device's labels are lost and nothing is duplicated.
        expect(mergeTags(['investor'], ['plumber'])).toEqual(['investor', 'plumber']);
    });

    it('collapses a case collision, keeping the server spelling', () => {
        // "Investor" and "investor" are one label to a person; letting both
        // survive would put them side by side in the chip row.
        expect(mergeTags(['Investor'], ['investor'])).toEqual(['Investor']);
    });

    it('drops empties and trims', () => {
        expect(mergeTags(['  investor  ', ''], ['   ', 'plumber'])).toEqual([
            'investor',
            'plumber',
        ]);
    });

    it('is idempotent', () => {
        const merged = mergeTags(['a'], ['b']);
        expect(mergeTags(merged, ['a', 'b'])).toEqual(merged);
    });

    it('truncates to the server ceiling rather than letting the merge 400', () => {
        // A promotion that fails takes the notes with it. Losing the 51st tag is
        // a far better outcome than losing the note.
        const server = Array.from({ length: CRM_LIMITS.maxTags }, (_, i) => `s-${i}`);
        const merged = mergeTags(server, ['one-too-many']);
        expect(merged).toHaveLength(CRM_LIMITS.maxTags);
        expect(merged).not.toContain('one-too-many');
    });
});
