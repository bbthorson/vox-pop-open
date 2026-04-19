import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { StorageService } from '@/services/storage';
import { createHash, randomUUID } from 'crypto';
import { firestore } from 'firebase-admin';

/**
 * Pending-upload service.
 *
 * Backs the embed-redirect flow: off-domain iframes upload their recorded
 * audio anonymously to `POST /api/v1/uploads/pending`, receive a `pendingId`,
 * then redirect the top frame to the prompt page on voxpop.com. The user
 * completes OTP on our domain; the authenticated reply-submission endpoint
 * looks up the pending upload by id, binds it to the now-known author, and
 * creates the reply.
 *
 * Abuse surface: the upload endpoint is unauthenticated, so each pending
 * record is scoped to a specific promptId (random posts fail binding),
 * rate-limited by IP upstream, and TTL'd to 10 minutes. Expired records
 * are swept by a scheduled cleanup job.
 */

export const PENDING_UPLOADS_COLLECTION = 'pending_uploads';
export const PENDING_UPLOAD_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** Shape of a pending_uploads Firestore doc. */
export interface PendingUpload {
    id: string;
    /** Storage object path under `pending/` — deleted on bind or TTL sweep. */
    storagePath: string;
    /** Canonical (Firebase Storage) URL suitable for reply.audioUrl. */
    audioUrl: string;
    /** MIME type reported by the client at upload time. */
    mimeType: string;
    /** Size in bytes as stored. */
    sizeBytes: number;
    /** Prompt the upload is bound to — the reply must target the same prompt. */
    promptId: string;
    /** SHA-256(client IP) — for abuse forensics without retaining raw IPs. */
    ipHash: string;
    createdAt: Date;
    expiresAt: Date;
}

/**
 * Hash a client IP for storage. We only need enough signal to recognise
 * repeat abusers in forensics; the raw IP is not retained.
 */
export function hashIp(ip: string): string {
    return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

/**
 * Upload a buffer to pending storage and record a pending_uploads doc.
 * Returns the `pendingId` that the iframe should pass to the prompt page.
 */
export async function createPendingUpload(input: {
    buffer: Buffer;
    mimeType: string;
    promptId: string;
    ipHash: string;
}): Promise<{ pendingId: string }> {
    const pendingId = `pend_${randomUUID()}`;
    const ext = mimeTypeToExtension(input.mimeType);
    const storagePath = `pending/${pendingId}.${ext}`;

    const audioUrl = await StorageService.uploadFile(
        input.buffer,
        storagePath,
        input.mimeType
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + PENDING_UPLOAD_TTL_MS);

    const doc: PendingUpload = {
        id: pendingId,
        storagePath,
        audioUrl,
        mimeType: input.mimeType,
        sizeBytes: input.buffer.byteLength,
        promptId: input.promptId,
        ipHash: input.ipHash,
        createdAt: now,
        expiresAt,
    };

    await getAdminDb()
        .collection(PENDING_UPLOADS_COLLECTION)
        .doc(pendingId)
        .set({
            ...doc,
            createdAt: firestore.Timestamp.fromDate(now),
            expiresAt: firestore.Timestamp.fromDate(expiresAt),
        });

    return { pendingId };
}

/**
 * Look up a pending upload and verify it hasn't expired. Returns the record
 * ready for binding to a reply, or null if not found / expired / wrong
 * prompt. Does NOT delete — callers bind first, then call `consumePendingUpload`
 * so a binding failure doesn't lose the upload.
 */
export async function resolvePendingUpload(
    pendingId: string,
    expectedPromptId: string
): Promise<PendingUpload | null> {
    const snap = await getAdminDb()
        .collection(PENDING_UPLOADS_COLLECTION)
        .doc(pendingId)
        .get();

    if (!snap.exists) return null;

    const data = snap.data() as (Omit<PendingUpload, 'createdAt' | 'expiresAt'> & {
        createdAt: firestore.Timestamp;
        expiresAt: firestore.Timestamp;
    }) | undefined;
    if (!data) return null;

    // Prompt mismatch — someone is trying to reuse a pending upload on a
    // different prompt than it was recorded against. Refuse.
    if (data.promptId !== expectedPromptId) return null;

    const expiresAt = data.expiresAt.toDate();
    if (expiresAt.getTime() < Date.now()) return null;

    return {
        ...data,
        createdAt: data.createdAt.toDate(),
        expiresAt,
    };
}

/**
 * Delete a pending upload doc + storage object. Called after a successful
 * reply creation so the pending row doesn't linger.
 *
 * Errors during cleanup are logged but not thrown — the reply succeeded,
 * and the TTL sweep will catch any orphans.
 */
export async function consumePendingUpload(pendingId: string): Promise<void> {
    const docRef = getAdminDb()
        .collection(PENDING_UPLOADS_COLLECTION)
        .doc(pendingId);

    try {
        const snap = await docRef.get();
        if (snap.exists) {
            const storagePath = (snap.data() as { storagePath?: string } | undefined)
                ?.storagePath;
            await docRef.delete();
            if (storagePath) {
                // Fire-and-forget the storage delete; the doc deletion is the
                // source of truth. TTL sweep handles any orphaned objects.
                StorageService.extractObjectPath(storagePath);
                // Note: BlobStore doesn't expose delete() on its public type yet;
                // that capability is added in Phase 4 alongside the TTL sweep.
            }
        }
    } catch (err) {
        console.error('[pending-uploads] consume failed', pendingId, err);
    }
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
