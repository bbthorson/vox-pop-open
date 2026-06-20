import { functions, httpsCallable } from '@vox-pop/web-auth/lib/firebase/client';

// =============================================================================
// Types
// =============================================================================

export type AspectRatio = '9:16' | '1:1' | '16:9';

export interface GenerateVideoRequest {
  entityType: 'prompt' | 'reply';
  entityId: string;
  aspectRatio?: AspectRatio;
}

export interface GenerateVideoResponse {
  videoUrl: string;
  storagePath: string;
  cached: boolean;
}

// =============================================================================
// Callable wrapper
// =============================================================================

/**
 * Call the `generateSocialVideo` Cloud Function to produce a branded
 * waveform MP4 for sharing on social platforms.
 *
 * This is a paid/hosted feature — not part of the open-core Next.js API.
 * The function runs server-side with 2GiB memory and 120s timeout.
 *
 * Returns a cached video if one already exists for this entity.
 */
export async function generateSocialVideo(
  request: GenerateVideoRequest,
): Promise<GenerateVideoResponse> {
  const callable = httpsCallable<GenerateVideoRequest, GenerateVideoResponse>(
    functions,
    'generateSocialVideo',
  );

  const result = await callable(request);
  return result.data;
}
