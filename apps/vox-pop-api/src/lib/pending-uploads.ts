import { createHash, randomUUID } from 'crypto';
import type { Context } from 'hono';
import type { AudioEmbed } from 'shared/types/audio';
import { pendingUploadStore, stagedAudioStore } from './ports/bindings.js';
import type { PendingUploadRecord } from './ports/pending-uploads.js';
import { uploadBlobToAntiphony } from './antiphony-client.js';
import { resolveReplyUploadTarget } from './reply-space.js';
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
 * This is the BFF's **only** use of blob storage (R2). The staged object is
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
 *
 * ## Where the storage went
 *
 * To Postgres (the rows) and R2 (the bytes), reached only through `PendingUploadStore` and
 * `StagedAudioStore` (`lib/ports/pending-uploads.ts`), bound to Postgres and R2
 * in `lib/ports/bindings-storage.ts`. What stays here is the policy: the id and object-key
 * conventions, the post-scope check, the TTL and its enforcement, and the
 * order of operations at bind time. What left is which database and which
 * bucket. `specs/future/cloudflare-migration.md` § 2 flagged this module as
 * unplanned Phase C work precisely because the two were tangled.
 */

/**
 * The TTL. Short on purpose: the window between an anonymous recording and the
 * authenticated `POST /replies` that binds it is a redirect and an OTP, not a
 * coffee break, and every un-bound row is audio held for someone who never
 * proved who they were.
 *
 * Enforced on read by `resolvePendingUpload`, *not* delegated to the backend.
 * Firestore's TTL policy deletes lazily — hours late is normal — so treating
 * "the row is still there" as "the row is still valid" would silently stretch a
 * ten-minute window into an afternoon. The same reasoning outlives Firestore,
 * which is why the check sits here and not in the adapter.
 */
const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000;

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
    bytes: Uint8Array<ArrayBuffer>;
    mimeType: string;
    parentPostId: string;
    ipHash: string;
}): Promise<{ pendingId: string }> {
    const pendingId = `pend_${randomUUID()}`;
    const storagePath = `pending/${pendingId}.${mimeTypeToExtension(input.mimeType)}`;

    // Bytes first: a staged object with no row is collected by the sweep,
    // whereas a row pointing at bytes that were never written would resolve and
    // then 502 at bind time.
    await stagedAudioStore.save(storagePath, input.bytes, input.mimeType);

    await pendingUploadStore.put({
        id: pendingId,
        storagePath,
        mimeType: input.mimeType,
        sizeBytes: input.bytes.byteLength,
        parentPostId: input.parentPostId,
        ipHash: input.ipHash,
        expiresAt: new Date(Date.now() + PENDING_UPLOAD_TTL_MS),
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
): Promise<PendingUploadRecord | null> {
    // Absent, or a row the store couldn't map — a legacy core-api row (scoped
    // on `promptId`, so it carries no `parentPostId`) reads as absent there.
    const row = await pendingUploadStore.get(pendingId);
    if (!row) return null;

    // Scope mismatch = a rebinding attempt. Refuse.
    if (row.parentPostId !== expectedParentPostId) return null;

    // The TTL is enforced here, on every read, rather than being left to the
    // backend's own expiry — see `PENDING_UPLOAD_TTL_MS`.
    if (row.expiresAt.getTime() < Date.now()) return null;

    return row;
}

/**
 * Read the staged audio back as a `Blob`, to hand to Antiphony at bind time.
 * Blob (not raw bytes) because that's what `uploadBlobToAntiphony` forwards
 * straight into FormData — and it carries the MIME type with it.
 */
async function downloadPendingBlob(storagePath: string, mimeType: string): Promise<Blob> {
    return new Blob([await stagedAudioStore.read(storagePath)], { type: mimeType });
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
            pendingUploadStore.delete(pendingId),
            stagedAudioStore.delete(storagePath),
        ]);
    } catch (err) {
        logger.error(
            { err, pendingId },
            '[pending-uploads] consume failed — TTL sweep will collect the orphan',
        );
    }
}

/**
 * `error.code` on the 404 for a pending upload that has expired or never
 * existed. The reply route answers 404 for a closed prompt too, and the two
 * need different advice: an expired recording can be made again, a closed
 * prompt can't take one. Without the code the prompt page could only guess.
 */
export const PENDING_UPLOAD_EXPIRED = 'pending_upload_expired';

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
    | { ok: false; status: 404 | 502; message: string; code?: typeof PENDING_UPLOAD_EXPIRED }
> {
    const pending = await resolvePendingUpload(input.pendingUploadId, input.parentPostId);
    if (!pending) {
        return {
            ok: false,
            status: 404,
            message: 'Pending upload not found, expired, or does not match this prompt',
            code: PENDING_UPLOAD_EXPIRED,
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

    // Into the prompt's reply space, where the reply will be written. Fail
    // closed if the space cannot be ensured so private reply audio is never
    // permanently uploaded flat/public.
    const uploadTarget = await resolveReplyUploadTarget(c, input.parentPostId, input.actingActor);
    if (!uploadTarget) {
        return { ok: false, status: 502, message: 'Reply space unavailable' };
    }
    const upload = await uploadBlobToAntiphony(c, {
        file: staged,
        filename: `reply.${mimeTypeToExtension(pending.mimeType)}`,
        actingActor: input.actingActor,
        contentType: pending.mimeType,
        ...(uploadTarget.kind === 'hosted' ? { space: uploadTarget.space } : { remoteSpace: uploadTarget.remoteSpace }),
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
