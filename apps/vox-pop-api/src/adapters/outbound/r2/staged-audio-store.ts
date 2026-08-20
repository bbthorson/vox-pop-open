import { getR2Client, r2ObjectUrl } from '../../../lib/r2.js';
import type { StagedAudioStore } from '../../../lib/ports/pending-uploads.js';

/**
 * R2-wired `StagedAudioStore` — the parked bytes of the anonymous
 * pending-upload flow.
 *
 * Replaces the Firebase Storage half of
 * `adapters/outbound/firebase/pending-upload-store.ts`. It was the **last**
 * binding in `lib/ports/bindings.ts` hardcoded to Firebase, held back
 * deliberately while every other adapter moved behind the `DATABASE_URL`
 * switch, because bytes are not rows and needed their own destination.
 *
 * Keys are unchanged (`pending/{id}.{ext}` — the caller mints them), so nothing
 * above this port can tell the difference. Per `lib/ports/pending-uploads.ts`,
 * nothing is ever *served* from here: the BFF writes an object, reads it back
 * once when the reply binds, and deletes it. Canonical audio lives in
 * Antiphony's content-addressed bucket, so there is no URL, no signed URL, and
 * no public access to get wrong.
 *
 * ## Why there is no object migration
 *
 * The TTL is ten minutes (`lib/pending-uploads.ts`). Every object in the old
 * bucket at deploy time is expired, or expires before anyone could bind it, and
 * the caller refuses a lapsed row regardless. Deploying *is* the cutover; the
 * worst case is one visitor re-recording.
 */

/** Overridable so a Neon-style branch/bucket per environment stays possible. */
function bucket(): string {
    return process.env.R2_STAGED_AUDIO_BUCKET || 'vox-pop-staged-audio';
}

/**
 * Read an error body for the log without letting a huge or hung response turn a
 * failed write into a worse failure. R2's S3 errors are small XML documents.
 */
async function describe(response: Response): Promise<string> {
    const body = await response.text().catch(() => '');
    return `${response.status} ${response.statusText}${body ? `: ${body.slice(0, 512)}` : ''}`;
}

export const r2StagedAudioStore: StagedAudioStore = {
    async save(path: string, bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<void> {
        const client = getR2Client();
        const response = await client.fetch(r2ObjectUrl(bucket(), path), {
            method: 'PUT',
            // Signed as `x-amz-content-sha256: UNSIGNED-PAYLOAD`, which is
            // aws4fetch's default over HTTPS and which R2 accepts — the bytes
            // are integrity-protected by TLS rather than by the signature. Do
            // not "fix" this by hashing the body: it buys nothing here and
            // costs a full pass over every upload.
            body: bytes,
            headers: { 'content-type': mimeType },
        });

        if (!response.ok) {
            throw new Error(`[r2] staged audio write failed for ${path} — ${await describe(response)}`);
        }
    },

    async read(path: string): Promise<Uint8Array<ArrayBuffer>> {
        const client = getR2Client();
        const response = await client.fetch(r2ObjectUrl(bucket(), path));

        if (!response.ok) {
            // Deliberately throws on 404 rather than returning empty bytes. The
            // port says `read` rejects when the object is missing, and the
            // caller turns that into a "recording expired" 404 — whereas a
            // zero-length Blob would sail on and create a silent, empty reply.
            throw new Error(`[r2] staged audio read failed for ${path} — ${await describe(response)}`);
        }

        // `new Uint8Array(ArrayBuffer)` rather than the response body directly:
        // the port requires `Uint8Array<ArrayBuffer>` so the caller can hand it
        // to `new Blob([…])` without a cast. See the note on `read` in the port.
        return new Uint8Array(await response.arrayBuffer());
    },

    async delete(path: string): Promise<void> {
        const client = getR2Client();
        const response = await client.fetch(r2ObjectUrl(bucket(), path), { method: 'DELETE' });

        // S3 DELETE is idempotent and answers 204 for an absent key, so a 404
        // should not occur — but the port requires idempotence, and treating it
        // as an error here would break the cleanup path that runs *after* a
        // successful bind, turning a no-op into a logged failure.
        if (!response.ok && response.status !== 404) {
            throw new Error(`[r2] staged audio delete failed for ${path} — ${await describe(response)}`);
        }
    },
};
