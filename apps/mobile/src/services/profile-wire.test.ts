import { PROFILE_LIMITS } from '@vox-pop/shared/types/settings';
import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import { describe, expect, it } from 'vitest';
import {
    buildProfilePatch,
    toAvatarFilePart,
    toProfileFormValues,
    validateAvatarPick,
} from './profile-wire';

/** A profile as the BFF hands it back, with the nullable fields populated. */
function profileFixture(overrides: Partial<ProfileViewSelf> = {}): ProfileViewSelf {
    return {
        id: 'uid-1',
        handle: 'bthorson',
        displayName: 'Brad',
        bio: 'Podcaster.',
        website: 'https://example.com',
        links: [{ label: 'Podcast', url: 'https://pod.example.com' }],
        unreadReplyCount: 0,
        newReplierCount: 0,
        ...overrides,
    } as ProfileViewSelf;
}

describe('toProfileFormValues', () => {
    it('carries every published field across', () => {
        expect(toProfileFormValues(profileFixture())).toEqual({
            handle: 'bthorson',
            displayName: 'Brad',
            bio: 'Podcaster.',
            website: 'https://example.com',
            links: [{ label: 'Podcast', url: 'https://pod.example.com' }],
        });
    });

    it('collapses null and undefined to empty form values', () => {
        // A TextInput handed `undefined` silently becomes uncontrolled, so
        // "absent" has to arrive as '' — not as null, and not as missing.
        const values = toProfileFormValues(
            profileFixture({
                handle: null,
                displayName: null,
                bio: null,
                website: null,
                links: undefined,
            }),
        );
        expect(values).toEqual({
            handle: '',
            displayName: '',
            bio: '',
            website: '',
            links: [],
        });
    });
});

describe('an account that goes by its atproto handle', () => {
    it('has no handle to edit, and saves without one', () => {
        const values = toProfileFormValues(
            profileFixture({
                handle: 'brad.example.com',
                bluesky: { handle: 'brad.example.com', did: 'did:plc:abc' },
            }),
        );
        expect(values.handle).toBeUndefined();
        expect('handle' in buildProfilePatch(values)).toBe(false);
    });
});

describe('buildProfilePatch', () => {
    const values = toProfileFormValues(profileFixture());

    it('sends the published fields', () => {
        expect(buildProfilePatch(values)).toEqual({
            handle: 'bthorson',
            displayName: 'Brad',
            bio: 'Podcaster.',
            website: 'https://example.com',
            links: [{ label: 'Podcast', url: 'https://pod.example.com' }],
        });
    });

    it('omits avatarUrl unless a new avatar was uploaded', () => {
        // `avatarUrl` is nullable server-side, so sending it as null on every
        // save would wipe the existing avatar.
        expect('avatarUrl' in buildProfilePatch(values)).toBe(false);
        expect('avatarUrl' in buildProfilePatch(values, null)).toBe(false);
        expect(buildProfilePatch(values, 'https://cdn.example/a.jpg').avatarUrl).toBe(
            'https://cdn.example/a.jpg',
        );
    });

    it('never sends a missing website as undefined', () => {
        expect(buildProfilePatch({ ...values, website: '' }).website).toBe('');
    });
});

describe('validateAvatarPick', () => {
    it('accepts an image the endpoint stores', () => {
        expect(
            validateAvatarPick({ uri: 'file:///a.jpg', mimeType: 'image/jpeg', fileSize: 1024 }),
        ).toEqual({ ok: true });
    });

    it('rejects a type the endpoint would 400 on', () => {
        const result = validateAvatarPick({ uri: 'file:///a.heic', mimeType: 'image/heic' });
        expect(result.ok).toBe(false);
    });

    it('rejects an oversized image before the upload is spent', () => {
        const result = validateAvatarPick({
            uri: 'file:///a.png',
            mimeType: 'image/png',
            fileSize: PROFILE_LIMITS.avatarMaxBytes + 1,
        });
        expect(result).toEqual({ ok: false, message: 'Image too large. Maximum size is 5MB.' });
    });

    it('allows an unknown size through — the server still enforces the ceiling', () => {
        expect(validateAvatarPick({ uri: 'file:///a.png', mimeType: 'image/png' })).toEqual({
            ok: true,
        });
    });
});

describe('toAvatarFilePart', () => {
    it('names the part from the MIME type, not the picked filename', () => {
        // The server derives the stored extension the same way, and for a
        // security reason: a picker-supplied name is not trustworthy.
        expect(
            toAvatarFilePart({
                uri: 'file:///tmp/IMG_0001.HEIC',
                mimeType: 'image/png',
                fileName: 'evil.html',
            }),
        ).toEqual({ uri: 'file:///tmp/IMG_0001.HEIC', name: 'avatar.png', type: 'image/png' });
    });

    it('normalizes a parameterized MIME type', () => {
        expect(toAvatarFilePart({ uri: 'file:///a', mimeType: 'IMAGE/WEBP; q=1' })).toEqual({
            uri: 'file:///a',
            name: 'avatar.webp',
            type: 'image/webp',
        });
    });
});
