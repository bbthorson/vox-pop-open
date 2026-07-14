import { createHash, randomUUID } from 'crypto';
import type { Context } from 'hono';
import type { AudioEmbed } from 'shared/types/audio';
import { getAdminDb, getAdmin, getAdminStorage } from './firebase-admin.js';
import { uploadBlobToAntiphony } from './antiphony-client.js';
import { logger } from './logger.js';

/**
 * Anonymous pending-upload holding area (F7 D pt.2) — the embed-redirect flow.
 *
 * An off-domain iframe records a reply *before* anyone has authenticated. We
 * can't write it to Antiphony yet: `POST /audio/upload` is behind `requireAuth`
 * and needs an acting actor. So the bytes are parked here (10-minute TTL,
 * scoped to the parent post), the top frame redirects to the prompt page with
 * `?pending=<id>`, and the authenticated `POST /replies` binds them — uploading
 * to Antiphony at that point, when the actor is finally known.
 *
 * This is the BFF's **only** use of Firebase Storage. The staged object is
 * temporary and is deleted once the reply binds — canonical audio lives in
 * Antiphony's content-addressed bucket, never here. Unlike core-api's version
 * (which this replaces), the row therefore stores no `audioUrl`: the staged
 * object is never served to anyone.
 *
 * Shares the `pending_uploads` collection with the legacy core-api rows, but
 * keys the scope on `parentPostId` (an Antiphony post id) where core-api used
 * `promptId` (a legacy prompt id). The two shapes reject each other's rows —
 * a missing field can't equal the expected id, so `resolvePendingUpload`
 * returns null and the caller 404s. Fail-closed in both directions, which is
 * what we want: the id spaces are different and a cross-bind would be wrong.
 */

export const PENDING_UPLOADS_COLLECTION = 'pending_uploads';
export const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000;

export interface PendingUpload {
    id: string;
    storagePath: string;
    mimeType: string;
    sizeBytes: number;
    /** The Antiphony post the reply will hang off. Rebinding elsewhere is refused. */
    parentPostId: string;
    ipHash: string;
    expiresAt: Date;
}

/** SHA-256 of the client IP, truncated — enough for abuse forensics, no raw addresses retained. */
export function hashIp(ip: string): string {
    return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

function mimeTypeToExtension(mime: string): string {
    switch (mime) {
        case 'audio/m4a':
        case 'audio/x-m4a':
        case 'audio/mp4':
            return 'm4a';
        case 'audio/mpeg':
            return 'mp3';
        case 'audio/webm':
            return 'webm';
        case 'audio/ogg':
            return 'ogg';
        case 'audio/wav':
            return 'wav';
        default:
            return 'm4a';
    }
}

/**
 * Stage audio bytes under `pending/{id}.{ext}` and record a TTL'd row scoped to
 * `parentPostId`. Returns the id the iframe passes to the top frame as
 * `?pending=`.
 */
export async function createPendingUpload(input: {
    bytes: Uint8Array;
    mimeType: string;
    parentPostId: string;
    ipHash: string;
}): Promise<{ pendingId: string }> {
    const pendingId = `pend_${randomUUID()}`;
    const storagePath = `pending/${pendingId}.${mimeTypeToExtension(input.mimeType)}`;

    await getAdminStorage()
        .bucket()
        .file(storagePath)
        .save(Buffer.from(input.bytes), { metadata: { contentType: input.mimeType } });

    const expiresAt = new Date(Date.now() + PENDING_UPLOAD_TTL_MS);

    await getAdminDb()
        .collection(PENDING_UPLOADS_COLLECTION)
        .doc(pendingId)
        .set({
            id: pendingId,
            storagePath,
            mimeType: input.mimeType,
            sizeBytes: input.bytes.byteLength,
            parentPostId: input.parentPostId,
            ipHash: input.ipHash,
            createdAt: getAdmin().firestore.Timestamp.now(),
            expiresAt: getAdmin().firestore.Timestamp.fromDate(expiresAt),
        });

    return { pendingId };
}

/**
 * Look up a pending upload and verify it's bindable: exists, not expired, and
 * scoped to the post being replied to. Returns null (not an error) on any miss
 * so the caller can surface a friendly 404.
 *
 * Does NOT delete — binding succeeds first, then `consumePendingUpload` cleans
 * up, so a transient reply-create failure doesn't lose the recording.
 */
export async function resolvePendingUpload(
    pendingId: string,
    expectedParentPostId: string,
): Promise<PendingUpload | null> {
    const snap = await getAdminDb().collection(PENDING_UPLOADS_COLLECTION).doc(pendingId).get();
    if (!snap.exists) return null;

    const data = snap.data();
    if (!data) return null;

    // Scope mismatch = a rebinding attempt (or a legacy core-api row, whose
    // `parentPostId` is undefined). Refuse either way.
    if (data.parentPostId !== expectedParentPostId) return null;

    // A row with no usable TTL can't be shown to be unexpired, so treat it as
    // unbindable rather than trusting it (or throwing on `undefined.toDate()`).
    if (typeof data.expiresAt?.toDate !== 'function') return null;
    const expiresAt: Date = data.expiresAt.toDate();
    if (expiresAt.getTime() < Date.now()) return null;

    return {
        id: snap.id,
        storagePath: data.storagePath,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        parentPostId: data.parentPostId,
        ipHash: data.ipHash,
        expiresAt,
    };
}

/**
 * Read the staged audio back as a `Blob`, to hand to Antiphony at bind time.
 * Blob (not raw bytes) because that's what `uploadBlobToAntiphony` forwards
 * straight into FormData — and it carries the MIME type with it.
 */
export async function downloadPendingBlob(storagePath: string, mimeType: string): Promise<Blob> {
    const [buffer] = await getAdminStorage().bucket().file(storagePath).download();
    // Node's `Buffer` types as `Buffer<ArrayBufferLike>`, which is NOT assignable
    // to `BlobPart` — narrowing it to a `Uint8Array` view satisfies the type
    // without an `as` cast papering over it.
    return new Blob([new Uint8Array(buffer)], { type: mimeType });
}

/**
 * Drop the staged row AND the staged object once Antiphony has the bytes.
 * Best-effort: the reply already succeeded, and the TTL sweep collects orphans.
 * Deleting the object matters here in a way it didn't for core-api — there, the
 * staged file *was* the canonical audio; here it's a duplicate of what
 * Antiphony now stores.
 */
export async function consumePendingUpload(pendingId: string, storagePath: string): Promise<void> {
    try {
        await Promise.all([
            getAdminDb().collection(PENDING_UPLOADS_COLLECTION).doc(pendingId).delete(),
            getAdminStorage().bucket().file(storagePath).delete({ ignoreNotFound: true }),
        ]);
    } catch (err) {
        logger.error(
            { err, pendingId },
            '[pending-uploads] consume failed — TTL sweep will collect the orphan',
        );
    }
}

/**
 * Turn a `pendingUploadId` into the `AudioEmbed` a reply carries: resolve the
 * staged row, read the bytes back, and upload them to Antiphony **as the
 * now-authenticated actor** — the step that couldn't happen when the embed
 * recorded them.
 *
 * Does not consume the row: the caller consumes only after the reply write
 * lands, so a failed write leaves the recording recoverable (the user can retry
 * within the TTL rather than losing what they said).
 */
export async function resolvePendingEmbed(
    c: Context,
    input: { pendingUploadId: string; parentPostId: string; actingActor: string },
): Promise<
    | { ok: true; embed: AudioEmbed; storagePath: string }
    | { ok: false; status: 404 | 502; message: string }
> {
    const pending = await resolvePendingUpload(input.pendingUploadId, input.parentPostId);
    if (!pending) {
        return {
            ok: false,
            status: 404,
            message: 'Pending upload not found, expired, or does not match this prompt',
        };
    }

    let staged: Blob;
    try {
        staged = await downloadPendingBlob(pending.storagePath, pending.mimeType);
    } catch (err) {
        logger.error(
            { err, pendingId: pending.id, requestId: c.get('requestId') },
            '[pending-uploads] staged bytes unreadable',
        );
        return { ok: false, status: 502, message: 'Staged audio could not be read' };
    }

    const upload = await uploadBlobToAntiphony(c, {
        file: staged,
        filename: `reply.${mimeTypeToExtension(pending.mimeType)}`,
        actingActor: input.actingActor,
    });

    if (!upload.ok || !upload.data) {
        logger.error(
            { pendingId: pending.id, status: upload.status, requestId: c.get('requestId') },
            '[pending-uploads] Antiphony rejected the staged blob',
        );
        return { ok: false, status: 502, message: 'Audio upload failed' };
    }

    return {
        ok: true,
        storagePath: pending.storagePath,
        embed: { $type: 'dev.antiphony.embed.audio', audio: upload.data.blob },
    };
}

// Single source of truth for client-IP extraction, shared with the rate-limit
// middleware.
export { extractClientIp } from './client-ip.js';
