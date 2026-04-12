import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { storage } from '@/lib/firebase/client';

export interface UploadResult {
  url: string;
  path: string;
}

/**
 * Uploads an audio blob to Firebase Storage.
 *
 * @param blob The audio blob to upload.
 * @param path The destination path in storage.
 * @param metadata Optional metadata.
 * @returns Object containing the download URL and the storage path.
 */
export async function uploadAudio(
  blob: Blob,
  path: string,
  metadata?: { contentType?: string; customMetadata?: Record<string, string> }
): Promise<UploadResult> {
  const storageRef = ref(storage, path);

  await uploadBytes(storageRef, blob, {
    contentType: metadata?.contentType || 'audio/webm',
    customMetadata: metadata?.customMetadata,
  });

  const url = await getDownloadURL(storageRef);
  return { url, path };
}

/**
 * Generates a standardized path for prompts.
 * Format: prompts/{userId}/{fileId}.webm
 */
export function getPromptStoragePath(userId: string): string {
  const fileId = crypto.randomUUID();
  return `prompts/${userId}/${fileId}.webm`;
}

/**
 * Generates a standardized path for replies.
 * Format: replies/{promptId}/{userId}_{timestamp}.webm
 */
export function getReplyStoragePath(promptId: string, userId: string): string {
    return `replies/${promptId}/${userId}_${Date.now()}.webm`;
}
