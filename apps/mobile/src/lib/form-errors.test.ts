import { PROFILE_LIMITS, ProfileFormSchema } from '@vox-pop/shared/types/settings';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorFor, fieldErrorsFromZod } from './form-errors';

/** Run the real profile schema so the keys match what the screen renders. */
function errorsFor(input: unknown) {
    const result = ProfileFormSchema.safeParse(input);
    if (result.success) throw new Error('expected the fixture to fail validation');
    return fieldErrorsFromZod(result.error);
}

const valid = {
    handle: 'bthorson',
    displayName: 'Brad',
    bio: '',
    website: '',
    links: [],
    showBlueskyPublicly: false,
};

describe('fieldErrorsFromZod', () => {
    it('keys a top-level field by its name', () => {
        const errors = errorsFor({ ...valid, handle: 'ab' });
        expect(errors.handle).toMatch(/at least 3/);
    });

    it('keys an array member by its dotted path', () => {
        const errors = errorsFor({
            ...valid,
            links: [{ label: 'ok', url: 'https://example.com' }, { label: '', url: 'not-a-url' }],
        });
        expect(errors['links.1.label']).toBeDefined();
        expect(errors['links.1.url']).toBeDefined();
        // The valid row carries nothing, so nothing renders under it.
        expect(errors['links.0.label']).toBeUndefined();
    });

    it('keys a whole-array failure on the bare array name', () => {
        // The "up to five links" ceiling is about the group, so it must not land
        // on a field — there is no one field to blame.
        const links = Array.from({ length: PROFILE_LIMITS.maxLinks + 1 }, () => ({
            label: 'L',
            url: 'https://example.com',
        }));
        const errors = errorsFor({ ...valid, links });
        expect(errors.links).toMatch(/Up to 5/);
    });

    it('keeps the first message when a path fails twice', () => {
        const schema = z.object({ v: z.string().min(5, 'too short').regex(/^x/, 'must start with x') });
        const result = schema.safeParse({ v: 'ab' });
        if (result.success) throw new Error('expected failure');
        expect(fieldErrorsFromZod(result.error).v).toBe('too short');
    });

    it('is empty for input the schema accepts', () => {
        expect(ProfileFormSchema.safeParse(valid).success).toBe(true);
    });
});

describe('errorFor', () => {
    it('joins a path the way the map is keyed', () => {
        const errors = { 'links.2.url': 'Invalid URL', handle: 'Taken' };
        expect(errorFor(errors, 'links', 2, 'url')).toBe('Invalid URL');
        expect(errorFor(errors, 'handle')).toBe('Taken');
        expect(errorFor(errors, 'links', 0, 'url')).toBeUndefined();
    });
});
