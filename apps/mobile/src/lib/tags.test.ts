import { describe, it, expect } from 'vitest';
import {
    addTag,
    hasTag,
    MAX_TAGS,
    MAX_TAG_LENGTH,
    normalizeTag,
    parseTags,
    removeTag,
    serializeTags,
    serializeTagsOrNull,
} from './tags';

/**
 * The tag list rules.
 *
 * `TagEditor` cannot be rendered here (vitest reaches no react-native), which is
 * exactly why the rules it enforces live in a pure module: what counts as the
 * same tag, what the editor refuses, and what a stored blob decodes to are all
 * decided here rather than inside a component nothing can drive.
 */

describe('normalizeTag', () => {
    it('trims and squeezes internal whitespace', () => {
        expect(normalizeTag('  school   run  ')).toBe('school run');
    });

    it('clips to the server ceiling rather than refusing', () => {
        // The realistic way an over-long tag happens is a paste; keeping the
        // first 64 characters is more use than rejecting the whole thing.
        const long = 'x'.repeat(MAX_TAG_LENGTH + 20);
        expect(normalizeTag(long)).toHaveLength(MAX_TAG_LENGTH);
    });

    it('collapses a whitespace-only tag to empty', () => {
        expect(normalizeTag('   \n ')).toBe('');
    });
});

describe('hasTag', () => {
    it('matches ignoring case, because one label is one label', () => {
        expect(hasTag(['Investor'], 'investor')).toBe(true);
        expect(hasTag(['investor'], '  INVESTOR ')).toBe(true);
        expect(hasTag(['investor'], 'investors')).toBe(false);
    });
});

describe('addTag', () => {
    it('appends a normalized tag', () => {
        expect(addTag(['a'], '  school   run ')).toEqual({
            tags: ['a', 'school run'],
            rejected: null,
        });
    });

    it('preserves the spelling that arrived first', () => {
        // Lower-casing what someone typed makes proper nouns look wrong; the
        // case-insensitive compare is for identity, not for storage.
        const { tags } = addTag([], 'Investor');
        expect(tags).toEqual(['Investor']);
        expect(addTag(tags, 'investor').rejected).toBe('duplicate');
    });

    it('refuses an empty tag', () => {
        expect(addTag(['a'], '   ')).toEqual({ tags: ['a'], rejected: 'empty' });
    });

    it('refuses past the limit', () => {
        const full = Array.from({ length: MAX_TAGS }, (_, i) => `tag-${i}`);
        expect(addTag(full, 'one more')).toEqual({ tags: full, rejected: 'full' });
    });

    it('reports a duplicate as a duplicate even when the list is full', () => {
        // Re-adding something you already have should read as "you already have
        // it", not as "you are full" — the second is confusing and untrue.
        const full = Array.from({ length: MAX_TAGS }, (_, i) => `tag-${i}`);
        expect(addTag(full, 'tag-0').rejected).toBe('duplicate');
    });

    it('never mutates the list it was given', () => {
        const original = ['a'];
        addTag(original, 'b');
        expect(original).toEqual(['a']);
    });
});

describe('removeTag', () => {
    it('removes by exact stored value', () => {
        expect(removeTag(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    });

    it('leaves the list alone when nothing matches', () => {
        expect(removeTag(['a'], 'z')).toEqual(['a']);
    });
});

describe('parseTags / serializeTags', () => {
    it('round-trips', () => {
        expect(parseTags(serializeTags(['a', 'b']))).toEqual(['a', 'b']);
    });

    it('represents "no tags" as null in the nullable column form', () => {
        // `contacts.tags` is nullable so `COALESCE(excluded.tags, tags)` can
        // tell "this import carries no tags" from "this import clears them".
        // The CRM mirror is always written, so its form stays a plain string.
        expect(serializeTagsOrNull([])).toBeNull();
        expect(serializeTags([])).toBe('[]');
        expect(parseTags(null)).toEqual([]);
    });

    it('degrades instead of throwing on a blob it cannot read', () => {
        // Both homes write this column, and a row from a newer build must not
        // crash a contact screen.
        expect(parseTags('{"not":"an array"}')).toEqual([]);
        expect(parseTags('["a", 7, null, "b"]')).toEqual(['a', 'b']);
        expect(parseTags('nonsense')).toEqual([]);
    });
});
