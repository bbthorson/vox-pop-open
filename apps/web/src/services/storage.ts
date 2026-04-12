import 'server-only';
import { getAdminStorage } from '@/lib/firebase/admin';

const SIGNED_URL_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

export const StorageService = {
  /**
   * Upload a file to Cloud Storage.
   * Returns the GCS object path (not a public URL).
   * Use `getSignedUrl` to generate time-limited access URLs.
   */
  async uploadFile(buffer: Buffer, destinationPath: string, mimeType: string): Promise<string> {
    const bucket = getAdminStorage().bucket();
    const file = bucket.file(destinationPath);

    await file.save(buffer, {
      metadata: {
        contentType: mimeType,
      },
    });

    // Return the object path — callers use getSignedUrl() or the audio proxy for access.
    // Note: existing Firestore records may still contain full public GCS URLs.
    const bucketName = bucket.name;
    const encodedPath = encodeURIComponent(destinationPath).replace(/%2F/g, '/');
    return `https://storage.googleapis.com/${bucketName}/${encodedPath}`;
  },

  /**
   * Generate a time-limited signed URL for a storage object.
   * @param objectPath - The GCS object path (e.g. "audio/uid/file.webm")
   * @param expiresMs - Expiry duration in milliseconds (default: 1 hour)
   */
  async getSignedUrl(objectPath: string, expiresMs: number = SIGNED_URL_EXPIRY_MS): Promise<string> {
    const bucket = getAdminStorage().bucket();
    const file = bucket.file(objectPath);
    const [url] = await file.getSignedUrl({
      action: 'read',
      expires: Date.now() + expiresMs,
    });
    return url;
  },

  /**
   * Extract the GCS object path from a full storage URL.
   * Handles both `storage.googleapis.com` and `firebasestorage.googleapis.com` URLs.
   * Returns null if the URL doesn't match known patterns.
   */
  extractObjectPath(url: string): string | null {
    // Pattern 1: https://storage.googleapis.com/{bucket}/{path}
    const gcsMatch = url.match(/^https:\/\/storage\.googleapis\.com\/[^/]+\/(.+)$/);
    if (gcsMatch) return decodeURIComponent(gcsMatch[1]);

    // Pattern 2: https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{path}?...
    const fbMatch = url.match(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/);
    if (fbMatch) return decodeURIComponent(fbMatch[1]);

    return null;
  },
};
