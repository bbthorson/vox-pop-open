import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/users/me/avatar`. The route's own concerns: auth, the
 * size/MIME gate that replaces the `storage.rules` clause, and — the security
 * property that matters once Admin credentials bypass those rules — that the
 * object key is derived from the verified viewer rather than from client input.
 */

const save = vi.fn();
// Typed parameter so the object-key assertion below can read `mock.calls[0][0]`.
const file = vi.fn((_objectPath: string) => ({ save }));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    getAdminStorage: () => ({ bucket: () => ({ name: 'test-bucket', file }) }),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const upload = (f: File | null, headers: Record<string, string> = { authorization: 'Bearer t' }) => {
    const form = new FormData();
    if (f) form.append('file', f);
    return app().request('/api/v1/users/me/avatar', { method: 'POST', headers, body: form });
};

const imageFile = (bytes = 1024, type = 'image/png', name = 'me.png') =>
    new File([new Uint8Array(bytes)], name, { type });

beforeEach(() => {
    vi.resetAllMocks();
    file.mockReturnValue({ save });
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1' } as Awaited<
        ReturnType<typeof sessionVerifier.verifyToken>
    >);
});

describe('POST /api/v1/users/me/avatar', () => {
    it('401s without auth, without writing to storage', async () => {
        const res = await upload(imageFile(), {});

        expect(res.status).toBe(401);
        expect(save).not.toHaveBeenCalled();
    });

    it('stores the image and returns its public media URL', async () => {
        const res = await upload(imageFile(2048));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.avatarUrl).toMatch(
            /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/avatars%2Fu-1_\d+\.png\?alt=media$/,
        );
        expect(save).toHaveBeenCalledOnce();
        expect(save.mock.calls[0][1]).toEqual({ contentType: 'image/png' });
    });

    it('derives the object key from the verified viewer, not from the filename', async () => {
        // A filename crafted to look like another user's key. The stored path
        // must still be scoped to u-1 — this is what replaces the storage rule
        // that Admin credentials now bypass.
        await upload(imageFile(512, 'image/png', '../victim_9999.png'));

        const storedPath = file.mock.calls[0][0];
        expect(storedPath).toMatch(/^avatars\/u-1_\d+\.png$/);
        expect(storedPath).not.toContain('victim');
    });

    it('rejects an oversized image', async () => {
        const res = await upload(imageFile(5 * 1024 * 1024 + 1));

        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toMatch(/5MB/);
        expect(save).not.toHaveBeenCalled();
    });

    it('rejects a non-image type rather than trusting the extension', async () => {
        const res = await upload(imageFile(512, 'text/html', 'avatar.png'));

        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toMatch(/Unsupported image type/);
        expect(save).not.toHaveBeenCalled();
    });

    it('400s when the file field is missing', async () => {
        const res = await upload(null);

        expect(res.status).toBe(400);
        expect(save).not.toHaveBeenCalled();
    });
});
