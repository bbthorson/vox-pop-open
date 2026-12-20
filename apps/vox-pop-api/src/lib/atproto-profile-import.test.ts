import { describe, it, expect, vi } from 'vitest';
import { importAtprotoProfile } from './atproto-profile-import.js';
import type { AvatarStore } from './ports/avatar-store.js';

/**
 * Prefilling a new account from its network profile: what is taken, what is
 * left, and that nothing here ever throws.
 */

const DID = 'did:plc:abc';
const AVATAR = 'https://cdn.bsky.app/img/avatar/plain/did:plc:abc/bafkrei@jpeg';
const PROFILE_URL = `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(DID)}`;

function fakeStore(): AvatarStore & { save: ReturnType<typeof vi.fn> } {
    return {
        save: vi.fn(async () => undefined),
        publicUrl: (key: string) => `https://avatars.voxpop.audio/${key}`,
    } as unknown as AvatarStore & { save: ReturnType<typeof vi.fn> };
}

function jpeg(bytes = 16, headers: Record<string, string> = {}): Response {
    return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg', ...headers } });
}

/** A fetch answering the profile lookup with `profile` and the avatar with `avatar`. */
function fakeFetch(profile: () => Response, avatar: () => Response = () => jpeg()) {
    return vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === PROFILE_URL) return profile();
        if (url.startsWith('https://cdn.bsky.app/')) return avatar();
        throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
}

describe('importAtprotoProfile', () => {
    it('takes the display name and bio, and copies the avatar into the store', async () => {
        const store = fakeStore();
        const fetchImpl = fakeFetch(() =>
            Response.json({ did: DID, displayName: ' Brad ', description: 'Podcaster.', avatar: AVATAR }),
        );

        const imported = await importAtprotoProfile('uid-1', DID, { avatarStore: store, fetch: fetchImpl });

        expect(imported.displayName).toBe('Brad');
        expect(imported.bio).toBe('Podcaster.');
        expect(imported.avatarUrl).toMatch(/^https:\/\/avatars\.voxpop\.audio\/avatars\/uid-1_\d+\.jpg$/);
        expect(store.save).toHaveBeenCalledWith(
            expect.stringMatching(/^avatars\/uid-1_\d+\.jpg$/),
            expect.any(Uint8Array),
            'image/jpeg',
        );
    });

    it('leaves out a bio or display name too long for the profile, rather than cutting it', async () => {
        const fetchImpl = fakeFetch(() =>
            Response.json({ did: DID, displayName: 'x'.repeat(51), description: 'y'.repeat(161) }),
        );

        expect(await importAtprotoProfile('uid-1', DID, { avatarStore: fakeStore(), fetch: fetchImpl })).toEqual({});
    });

    it('returns nothing for an account the AppView has not seen', async () => {
        const fetchImpl = fakeFetch(() => Response.json({ error: 'InvalidRequest' }, { status: 400 }));
        expect(await importAtprotoProfile('uid-1', DID, { avatarStore: fakeStore(), fetch: fetchImpl })).toEqual({});
    });

    it('returns nothing when the answer is about a different DID', async () => {
        const fetchImpl = fakeFetch(() => Response.json({ did: 'did:plc:someone-else', displayName: 'Mallory' }));
        expect(await importAtprotoProfile('uid-1', DID, { avatarStore: fakeStore(), fetch: fetchImpl })).toEqual({});
    });

    it('never throws when the lookup does', async () => {
        const fetchImpl = vi.fn(async () => {
            throw new Error('network down');
        }) as unknown as typeof fetch;
        expect(await importAtprotoProfile('uid-1', DID, { avatarStore: fakeStore(), fetch: fetchImpl })).toEqual({});
    });

    it('refuses an avatar from any host but the Bluesky CDN', async () => {
        const store = fakeStore();
        const fetchImpl = fakeFetch(() =>
            Response.json({ did: DID, displayName: 'Brad', avatar: 'https://evil.example.com/a.jpg' }),
        );

        const imported = await importAtprotoProfile('uid-1', DID, { avatarStore: store, fetch: fetchImpl });

        expect(imported).toEqual({ displayName: 'Brad' });
        expect(store.save).not.toHaveBeenCalled();
    });

    it.each([
        ['a type the avatar endpoint does not accept', () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })],
        ['an image over the size limit', () => jpeg(16, { 'content-length': String(6 * 1024 * 1024) })],
        ['an empty body', () => jpeg(0)],
        ['an error response', () => new Response('', { status: 404 })],
    ])('keeps the rest of the profile when the avatar is %s', async (_label, avatar) => {
        const store = fakeStore();
        const fetchImpl = fakeFetch(() => Response.json({ did: DID, displayName: 'Brad', avatar: AVATAR }), avatar);

        const imported = await importAtprotoProfile('uid-1', DID, { avatarStore: store, fetch: fetchImpl });

        expect(imported).toEqual({ displayName: 'Brad' });
        expect(store.save).not.toHaveBeenCalled();
    });

    it('keeps the rest of the profile when saving the avatar fails', async () => {
        const store = fakeStore();
        store.save.mockRejectedValueOnce(new Error('R2 down'));
        const fetchImpl = fakeFetch(() => Response.json({ did: DID, displayName: 'Brad', avatar: AVATAR }));

        expect(await importAtprotoProfile('uid-1', DID, { avatarStore: store, fetch: fetchImpl })).toEqual({
            displayName: 'Brad',
        });
    });
});
