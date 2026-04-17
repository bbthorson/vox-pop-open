import 'server-only';
import { getAdminStorage } from '@/lib/firebase/admin';
import type { BlobStore } from '@vox-pop/core/services/storage-dependencies';

// Re-export the interface so apps/web callers can import it from this path.
export type { BlobStore } from '@vox-pop/core/services/storage-dependencies';

/**
 * Firebase Storage-backed `BlobStore`. Handles two URL formats in
 * `extractObjectPath` — current uploads produce `storage.googleapis.com`
 * URLs, but existing Firestore records may still contain legacy
 * `firebasestorage.googleapis.com` URLs.
 */
export const firebaseBlobStore: BlobStore = {
    async upload(buffer, destinationPath, mimeType) {
        const bucket = getAdminStorage().bucket();
        const file = bucket.file(destinationPath);

        await file.save(buffer, {
            metadata: {
                contentType: mimeType,
            },
        });

        // Return the canonical GCS URL. Callers use getSignedUrl() or the
        // audio proxy for actual access.
        const bucketName = bucket.name;
        const encodedPath = encodeURIComponent(destinationPath).replace(/%2F/g, '/');
        return `https://storage.googleapis.com/${bucketName}/${encodedPath}`;
    },

    async getSignedUrl(objectPath, expiresMs) {
        const bucket = getAdminStorage().bucket();
        const file = bucket.file(objectPath);
        const [url] = await file.getSignedUrl({
            action: 'read',
            expires: Date.now() + expiresMs,
        });
        return url;
    },

    extractObjectPath(url) {
        // Pattern 1 (current): https://storage.googleapis.com/{bucket}/{path}
        const gcsMatch = url.match(/^https:\/\/storage\.googleapis\.com\/[^/]+\/(.+)$/);
        if (gcsMatch) return decodeURIComponent(gcsMatch[1]);

        // Pattern 2 (legacy): https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{path}?...
        const fbMatch = url.match(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/);
        if (fbMatch) return decodeURIComponent(fbMatch[1]);

        return null;
    },
};
