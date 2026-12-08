// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { inlineAvatar, sniffImageMime } from './avatar';

/**
 * `inlineAvatar` is the one network read on the card's critical path that the
 * card doesn't need — so every way it can fail has to come back `null` (the
 * card then draws initials), never a throw and never garbage bytes.
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
// RIFF....WEBP — satori would accept it, resvg-wasm can't draw it.
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

function fetchReturning(body: BodyInit | null, init: ResponseInit = {}) {
    return vi.fn(async () => new Response(body, { status: 200, ...init }));
}

describe('sniffImageMime', () => {
    it('recognises PNG and JPEG by their magic bytes', () => {
        expect(sniffImageMime(PNG)).toBe('image/png');
        expect(sniffImageMime(JPEG)).toBe('image/jpeg');
    });

    it('rejects formats the rasterizer cannot draw, and non-images', () => {
        expect(sniffImageMime(WEBP)).toBeNull();
        expect(sniffImageMime(new TextEncoder().encode('<!doctype html>'))).toBeNull();
        expect(sniffImageMime(new Uint8Array())).toBeNull();
    });
});

describe('inlineAvatar', () => {
    it('inlines a PNG as a data URI, typed from the bytes not the header', async () => {
        // Object storage often answers octet-stream; the bytes are what count.
        const fetchImpl = fetchReturning(PNG, { headers: { 'content-type': 'application/octet-stream' } });
        const uri = await inlineAvatar('https://avatars.voxpop.audio/a.png', { fetchImpl });
        expect(uri).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`);
    });

    it('inlines a JPEG', async () => {
        const uri = await inlineAvatar('https://avatars.voxpop.audio/a.jpg', { fetchImpl: fetchReturning(JPEG) });
        expect(uri?.startsWith('data:image/jpeg;base64,')).toBe(true);
    });

    it('returns null without fetching when there is no usable https URL', async () => {
        const fetchImpl = fetchReturning(PNG);
        expect(await inlineAvatar(null, { fetchImpl })).toBeNull();
        expect(await inlineAvatar('', { fetchImpl })).toBeNull();
        expect(await inlineAvatar('not a url', { fetchImpl })).toBeNull();
        expect(await inlineAvatar('http://cdn.example.com/a.png', { fetchImpl })).toBeNull();
        expect(await inlineAvatar('https://evil.example.com/a.png', { fetchImpl })).toBeNull();
        expect(await inlineAvatar('data:image/png;base64,AAAA', { fetchImpl })).toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('returns null for a WebP avatar, so the card draws initials', async () => {
        const fetchImpl = fetchReturning(WEBP, { headers: { 'content-type': 'image/webp' } });
        expect(await inlineAvatar('https://avatars.voxpop.audio/a.webp', { fetchImpl })).toBeNull();
    });

    it('returns null for an error page, even one claiming to be an image', async () => {
        const html = new TextEncoder().encode('<html>denied</html>');
        expect(
            await inlineAvatar('https://avatars.voxpop.audio/a.png', {
                fetchImpl: fetchReturning(html, { status: 403, headers: { 'content-type': 'image/png' } }),
            }),
        ).toBeNull();
        expect(
            await inlineAvatar('https://avatars.voxpop.audio/a.png', {
                fetchImpl: fetchReturning(html, { headers: { 'content-type': 'image/png' } }),
            }),
        ).toBeNull();
    });

    it('refuses a body over the size cap, declared or not', async () => {
        const big = new Uint8Array(64);
        big.set(PNG);
        // Declared: refused on the header alone.
        expect(
            await inlineAvatar('https://avatars.voxpop.audio/a.png', {
                fetchImpl: fetchReturning(big, { headers: { 'content-length': '64' } }),
                maxBytes: 32,
            }),
        ).toBeNull();
        // Undeclared (a stream): refused once the running total passes the cap.
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(big.slice(0, 24));
                controller.enqueue(big.slice(24));
                controller.close();
            },
        });
        expect(
            await inlineAvatar('https://avatars.voxpop.audio/a.png', {
                fetchImpl: fetchReturning(stream),
                maxBytes: 32,
            }),
        ).toBeNull();
    });

    it('gives up on a slow avatar after the timeout', async () => {
        // Never answers; only the abort signal ends it.
        const fetchImpl: typeof fetch = (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
            });
        const started = Date.now();
        expect(
            await inlineAvatar('https://avatars.voxpop.audio/a.png', {
                fetchImpl,
                timeoutMs: 20,
            }),
        ).toBeNull();
        expect(Date.now() - started).toBeLessThan(1_000);
    });

    it('never throws when the fetch itself does', async () => {
        const fetchImpl = vi.fn(async () => {
            throw new TypeError('network down');
        });
        expect(await inlineAvatar('https://avatars.voxpop.audio/a.png', { fetchImpl })).toBeNull();
    });
});
