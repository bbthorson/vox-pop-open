import { describe, it, expect, beforeEach, afterEach } from 'vitest';

/**
 * The dev-only avatar serving route.
 *
 * Two things are worth asserting: that it round-trips bytes with the in-memory
 * store (so `dev:stack` genuinely works without R2 credentials), and — the one
 * that matters — that it is invisible without `VOXPOP_USE_EMULATOR`.
 */

process.env.LOG_LEVEL = 'silent';

const { createMemoryAvatarStore, DEV_AVATAR_PATH } = await import(
    '../../outbound/memory/avatar-store.js'
);
const { devAvatarsRoute } = await import('./dev-avatars.js');

const { Hono } = await import('hono');
const app = new Hono().route(DEV_AVATAR_PATH, devAvatarsRoute);

const store = createMemoryAvatarStore();
const originalEmulator = process.env.VOXPOP_USE_EMULATOR;

beforeEach(() => {
    process.env.VOXPOP_USE_EMULATOR = 'true';
});

afterEach(() => {
    if (originalEmulator === undefined) delete process.env.VOXPOP_USE_EMULATOR;
    else process.env.VOXPOP_USE_EMULATOR = originalEmulator;
});

describe('GET /api/v1/dev-avatars/:key', () => {
    it('serves bytes the memory store saved, with their mime type', async () => {
        await store.save('avatars/u-1_1.png', new Uint8Array([137, 80, 78, 71]), 'image/png');

        const res = await app.request(`${DEV_AVATAR_PATH}/avatars/u-1_1.png`);

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/png');
        expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([137, 80, 78, 71]);
    });

    it('serves the URL the store actually minted', async () => {
        // The store's `publicUrl` and this route's mount point are the same
        // fact. If they drift, dev avatars 404 with nothing to explain why.
        await store.save('avatars/u-2_9.jpg', new Uint8Array([1]), 'image/jpeg');

        const url = new URL(store.publicUrl('avatars/u-2_9.jpg'));
        expect((await app.request(url.pathname)).status).toBe(200);
    });

    it('does not cache, so a re-upload is visible', async () => {
        await store.save('avatars/u-3_1.png', new Uint8Array([1]), 'image/png');

        const res = await app.request(`${DEV_AVATAR_PATH}/avatars/u-3_1.png`);

        expect(res.headers.get('cache-control')).toBe('no-store');
    });

    it('404s for an unknown key', async () => {
        expect((await app.request(`${DEV_AVATAR_PATH}/avatars/nope.png`)).status).toBe(404);
    });

    it('404s — not 403 — when VOXPOP_USE_EMULATOR is unset', async () => {
        await store.save('avatars/u-4_1.png', new Uint8Array([1]), 'image/png');
        delete process.env.VOXPOP_USE_EMULATOR;

        // In a deployed service this route must be indistinguishable from one
        // that was never written. A 403 would confirm it exists.
        const res = await app.request(`${DEV_AVATAR_PATH}/avatars/u-4_1.png`);
        expect(res.status).toBe(404);
    });

    it('stays gated even when NODE_ENV is unset', async () => {
        // The gate is deliberately NOT `NODE_ENV !== 'production'`: that spelling
        // unlocks on a missing variable, which is the state a misconfigured
        // deployment is in.
        await store.save('avatars/u-5_1.png', new Uint8Array([1]), 'image/png');
        delete process.env.VOXPOP_USE_EMULATOR;
        const originalNodeEnv = process.env.NODE_ENV;
        delete process.env.NODE_ENV;

        try {
            expect((await app.request(`${DEV_AVATAR_PATH}/avatars/u-5_1.png`)).status).toBe(404);
        } finally {
            if (originalNodeEnv !== undefined) process.env.NODE_ENV = originalNodeEnv;
        }
    });
});
