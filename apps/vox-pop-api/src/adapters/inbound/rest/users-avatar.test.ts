import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/users/me/avatar`. The route's own concerns: auth, the
 * size/MIME gate that replaces the `storage.rules` clause, and — the security
 * property that carries the whole route now that no storage rule is involved —
 * that the object key is derived from the verified viewer rather than from
 * client input.
 */

const save = vi.fn();

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


// Mocked at the PORT, not at a storage SDK. The route's job is to decide the
// key and hand over the bytes; where those bytes land is the adapter's, and it
// has its own suite. Mocking a bucket here would tie these assertions to
// whichever vendor happened to be underneath — which is exactly what made the
// GCS write invisible to the Phase C audit in the first place.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    avatarStore: { save, publicUrl: (key: string) => `https://avatars.example/${key}` },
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
        // Whatever the store says the URL is — the route must return the
        // store's answer rather than build one, because this string is
        // persisted into users.avatar_url and only the store knows where its
        // objects are reachable from.
        expect(body.data.avatarUrl).toMatch(/^https:\/\/avatars\.example\/avatars\/u-1_\d+\.png$/);
        expect(save).toHaveBeenCalledOnce();
        expect(save.mock.calls[0]![2]).toBe('image/png');
    });

    it('derives the object key from the verified viewer, not from the filename', async () => {
        // A filename crafted to look like another user's key. The stored path
        // must still be scoped to u-1 — this is what replaces the storage rule
        // that Admin credentials now bypass.
        await upload(imageFile(512, 'image/png', '../victim_9999.png'));

        const storedKey = save.mock.calls[0]![0] as string;
        expect(storedKey).toMatch(/^avatars\/u-1_\d+\.png$/);
        expect(storedKey).not.toContain('victim');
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
