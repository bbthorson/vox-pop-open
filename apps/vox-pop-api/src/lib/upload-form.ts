import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';

/**
 * Room for everything in a multipart upload that is not the file: boundaries,
 * part headers, and the short text fields beside it (the longest is the
 * webhook's 3000-character `text`).
 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

type UploadForm = { ok: true; form: FormData } | { ok: false; reason: 'too-large' | 'malformed' };

/**
 * Read a multipart upload, refusing a body that cannot hold a file of
 * `maxFileBytes` or less.
 *
 * `c.req.formData()` buffers the entire request before the caller can look at
 * `file.size`, so a size check after it does not limit memory: Cloudflare lets
 * through bodies of 100 MB, and a Worker has 128 MB. A declared
 * `Content-Length` over the limit is refused without reading anything; a body
 * with no declared length is read only up to the limit.
 *
 * The caller still checks `file.size`: this bounds the request, which is
 * slightly larger than the file.
 *
 * Called from the handler rather than mounted as middleware so that a route
 * which authenticates in its handler (`ingest-webhook.ts`) does so first.
 */
export async function readUploadForm(c: Context, maxFileBytes: number): Promise<UploadForm> {
    let result: UploadForm = { ok: false, reason: 'malformed' };
    const limit = bodyLimit({
        maxSize: maxFileBytes + MULTIPART_OVERHEAD_BYTES,
        onError: () => {
            result = { ok: false, reason: 'too-large' };
            // Required by `bodyLimit`, and discarded: the caller answers.
            return new Response(null, { status: 413 });
        },
    });
    try {
        await limit(c, async () => {
            result = { ok: true, form: await c.req.formData() };
        });
    } catch {
        return { ok: false, reason: 'malformed' };
    }
    return result;
}
