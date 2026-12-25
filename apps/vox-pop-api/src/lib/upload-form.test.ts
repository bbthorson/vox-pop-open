import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { readUploadForm } from './upload-form.js';

const MAX_FILE = 1024;
/** Past the file limit AND the allowance for multipart headers and fields. */
const FAR_OVER = MAX_FILE + 64 * 1024 + 1;

const app = new Hono().post('/', async (c) => {
    const read = await readUploadForm(c, MAX_FILE);
    if (!read.ok) return c.json({ reason: read.reason });
    const file = read.form.get('file');
    return c.json({ size: file instanceof File ? file.size : null, note: read.form.get('note') });
});

/** A multipart request serialized to bytes, so a test controls how they arrive. */
async function multipart(fileBytes: number) {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(fileBytes)], 'a.webm', { type: 'audio/webm' }));
    form.append('note', 'hello');
    const req = new Request('http://test/', { method: 'POST', body: form });
    return { bytes: new Uint8Array(await req.arrayBuffer()), contentType: req.headers.get('content-type')! };
}

/** Streams `bytes` in 4 KB chunks, counting how many were pulled. */
function counted(bytes: Uint8Array) {
    const seen = { pulled: 0 };
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>(
        {
            pull(controller) {
                if (offset >= bytes.length) return controller.close();
                const chunk = bytes.slice(offset, offset + 4096);
                offset += chunk.length;
                seen.pulled += chunk.length;
                controller.enqueue(chunk);
            },
        },
        { highWaterMark: 0 },
    );
    return { stream, seen };
}

const send = async (body: ReadableStream<Uint8Array>, headers: Record<string, string>) =>
    (await app.request('/', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)).json();

describe('readUploadForm', () => {
    it('reads a form whose file is exactly at the limit, with its other fields', async () => {
        const { bytes, contentType } = await multipart(MAX_FILE);
        const { stream } = counted(bytes);
        expect(
            await send(stream, { 'content-type': contentType, 'content-length': String(bytes.length) }),
        ).toEqual({ size: MAX_FILE, note: 'hello' });
    });

    it('refuses a declared length over the limit without reading the body', async () => {
        const { bytes, contentType } = await multipart(FAR_OVER);
        const { stream, seen } = counted(bytes);
        expect(
            await send(stream, { 'content-type': contentType, 'content-length': String(bytes.length) }),
        ).toEqual({ reason: 'too-large' });
        expect(seen.pulled).toBe(0);
    });

    it('stops reading an undeclared length once it passes the limit', async () => {
        const { bytes, contentType } = await multipart(FAR_OVER * 4);
        const { stream, seen } = counted(bytes);
        expect(await send(stream, { 'content-type': contentType })).toEqual({ reason: 'too-large' });
        expect(seen.pulled).toBeLessThan(FAR_OVER + 2 * 4096);
    });

    it('still reads a small body with no declared length', async () => {
        const { bytes, contentType } = await multipart(100);
        expect(await send(counted(bytes).stream, { 'content-type': contentType })).toEqual({ size: 100, note: 'hello' });
    });

    it('reports a body that is not multipart as malformed', async () => {
        const { stream } = counted(new TextEncoder().encode('{}'));
        expect(await send(stream, { 'content-type': 'application/json' })).toEqual({ reason: 'malformed' });
    });
});
