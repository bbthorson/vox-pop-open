import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetR2Client } from '../../../lib/r2.js';

/**
 * R2-wired `AvatarStore`.
 *
 * The write half is the same shape as the staged-audio adapter's. What is
 * specific here — and what the whole of § 8.3 is about — is `publicUrl`: it is
 * built from a *different* origin than the one writes go to, and its output is
 * persisted into `users.avatar_url`. A wrong value there is a data migration,
 * not a config fix, and it is invisible to every automated check because a row
 * pointing at a dead host still validates.
 */

const fetchMock = vi.fn();
const { r2AvatarStore } = await import('./avatar-store.js');

beforeEach(() => {
    resetR2Client();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    process.env.R2_ACCOUNT_ID = 'acct123';
    process.env.R2_ACCESS_KEY_ID = 'ak';
    process.env.R2_SECRET_ACCESS_KEY = 'sk';
    process.env.AVATAR_PUBLIC_BASE_URL = 'https://avatars.voxpop.audio';
    delete process.env.R2_AVATARS_BUCKET;
});

afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of [
        'R2_ACCOUNT_ID',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'AVATAR_PUBLIC_BASE_URL',
        'R2_AVATARS_BUCKET',
    ]) {
        delete process.env[k];
    }
});

const bytes = () => new Uint8Array([1, 2, 3]);

describe('r2AvatarStore.save', () => {
    it('PUTs to the authenticated S3 endpoint, not the public domain', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2AvatarStore.save('avatars/u-1_123.png', bytes(), 'image/png');

        const req = fetchMock.mock.calls[0]![0] as Request;
        // The public custom domain is read-only and unauthenticated; writing
        // there would 405. These two origins are not interchangeable.
        expect(req.url).toBe('https://acct123.r2.cloudflarestorage.com/vox-pop-avatars/avatars/u-1_123.png');
        expect(req.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256/);
        expect(req.headers.get('content-type')).toBe('image/png');
    });

    it('marks the object immutable, because keys carry a timestamp', async () => {
        fetchMock.mockResolvedValue(new Response('', { status: 200 }));

        await r2AvatarStore.save('avatars/u-1_123.png', bytes(), 'image/png');

        // A re-upload mints a new key, so the bytes at a given key can never
        // change. Without this every render is a revalidation against R2.
        expect((fetchMock.mock.calls[0]![0] as Request).headers.get('cache-control')).toBe(
            'public, max-age=31536000, immutable',
        );
    });

    it('refuses to write at all when the public base is unset', async () => {
        delete process.env.AVATAR_PUBLIC_BASE_URL;

        await expect(r2AvatarStore.save('avatars/u-1_1.png', bytes(), 'image/png')).rejects.toThrow(
            /AVATAR_PUBLIC_BASE_URL is not set/,
        );
        // Checked BEFORE the write: succeeding here and then failing to build
        // the URL would leave an orphan object and a 500 for the user.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('surfaces a failed write', async () => {
        fetchMock.mockResolvedValue(new Response('nope', { status: 403, statusText: 'Forbidden' }));

        await expect(r2AvatarStore.save('avatars/u-1_1.png', bytes(), 'image/png')).rejects.toThrow(
            /avatar write failed for avatars\/u-1_1\.png — 403 Forbidden: nope/,
        );
    });
});

describe('r2AvatarStore.publicUrl', () => {
    it('builds from the public custom domain, not the S3 endpoint', async () => {
        expect(r2AvatarStore.publicUrl('avatars/u-1_123.png')).toBe(
            'https://avatars.voxpop.audio/avatars/u-1_123.png',
        );
    });

    it('tolerates a trailing slash on the configured base', async () => {
        process.env.AVATAR_PUBLIC_BASE_URL = 'https://avatars.voxpop.audio/';
        expect(r2AvatarStore.publicUrl('avatars/a.png')).toBe('https://avatars.voxpop.audio/avatars/a.png');
    });

    it('keeps `/` a separator when encoding the key', async () => {
        expect(r2AvatarStore.publicUrl('avatars/u 1.png')).toBe(
            'https://avatars.voxpop.audio/avatars/u%201.png',
        );
    });

    it('throws rather than defaulting when the base is unset', async () => {
        delete process.env.AVATAR_PUBLIC_BASE_URL;

        // A default would be a plausible-looking origin baked into every row
        // written before anyone noticed — and § 8.3's first trap is that such a
        // row still passes Zod, so nothing errors and the images simply stop.
        expect(() => r2AvatarStore.publicUrl('avatars/a.png')).toThrow(/AVATAR_PUBLIC_BASE_URL is not set/);
    });

    it('rejects a non-https base', async () => {
        process.env.AVATAR_PUBLIC_BASE_URL = 'http://avatars.voxpop.audio';

        // `users.avatar_url` is validated as `httpsUrl()`, so an http origin
        // would be written by this route and then rejected by the PATCH that
        // persists it — a 400 with no obvious cause.
        expect(() => r2AvatarStore.publicUrl('avatars/a.png')).toThrow(/must be an https:\/\/ origin/);
    });
});
