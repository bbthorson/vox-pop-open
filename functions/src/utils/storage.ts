import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import * as path from "path";

/** Allowed top-level storage prefixes for audio files */
const ALLOWED_PREFIXES = ["replies/", "prompts/", "audio/", "uploads/"];

/**
 * Validates that a storage path doesn't escape expected boundaries.
 * Prevents path traversal (e.g., "../../etc/passwd").
 */
function isValidStoragePath(p: string): boolean {
    const normalized = path.posix.normalize(p);
    // Must not escape root, must not be empty, must start with an allowed prefix
    if (normalized.startsWith("..") || normalized.startsWith("/")) return false;
    return ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Resolves a Firebase Storage URL or storage path into bucket + object path.
 * Shared utility used by waveformService, videoService, and aiService.
 */
export function resolveStorageLocation(
    audioUrl?: string,
    storagePath?: string,
): { bucket: string; path: string } | null {
    if (storagePath) {
        if (!isValidStoragePath(storagePath)) {
            logger.error("[storage] Invalid storage path rejected", { storagePath });
            return null;
        }
        const bucket = admin.storage().bucket().name;
        return { bucket, path: storagePath };
    }

    if (audioUrl) {
        try {
            const regex =
                /https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?]+)/;
            const match = audioUrl.match(regex);
            if (match) {
                const decoded = decodeURIComponent(match[2]);
                if (!isValidStoragePath(decoded)) {
                    logger.error("[storage] Invalid decoded path rejected", { decoded });
                    return null;
                }
                return {
                    bucket: match[1],
                    path: decoded,
                };
            }
        } catch (e) {
            logger.error("[storage] Error parsing storage URL", e);
        }
    }

    return null;
}
