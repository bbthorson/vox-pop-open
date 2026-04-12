import { useState, useCallback } from 'react';
import {
  generateSocialVideo,
  type AspectRatio,
  type GenerateVideoResponse,
} from '@/lib/video/generate-video';

export type VideoStatus = 'idle' | 'generating' | 'complete' | 'error';

interface UseVideoGenerationReturn {
  /** Current generation status */
  status: VideoStatus;
  /** Generated video URL (null until complete) */
  videoUrl: string | null;
  /** Error message if generation failed */
  error: string | null;
  /** Whether a cached video was returned (no generation needed) */
  cached: boolean;
  /** Trigger video generation */
  generate: (entityType: 'prompt' | 'reply', entityId: string, aspectRatio?: AspectRatio) => Promise<GenerateVideoResponse | null>;
  /** Reset state back to idle */
  reset: () => void;
}

/**
 * Hook for generating social share videos via the Cloud Function.
 *
 * Usage:
 * ```tsx
 * const { generate, status, videoUrl, error } = useVideoGeneration();
 *
 * <button onClick={() => generate('prompt', promptId)}>
 *   {status === 'generating' ? 'Generating...' : 'Share Video'}
 * </button>
 * ```
 */
export function useVideoGeneration(): UseVideoGenerationReturn {
  const [status, setStatus] = useState<VideoStatus>('idle');
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState(false);

  const generate = useCallback(
    async (
      entityType: 'prompt' | 'reply',
      entityId: string,
      aspectRatio?: AspectRatio,
    ): Promise<GenerateVideoResponse | null> => {
      setStatus('generating');
      setError(null);
      setVideoUrl(null);
      setCached(false);

      try {
        const result = await generateSocialVideo({
          entityType,
          entityId,
          aspectRatio,
        });

        setVideoUrl(result.videoUrl);
        setCached(result.cached);
        setStatus('complete');
        return result;
      } catch (err: unknown) {
        const message =
          (err as { message?: string })?.message ||
          'Video generation failed. Please try again.';
        setError(message);
        setStatus('error');
        return null;
      }
    },
    [],
  );

  const reset = useCallback(() => {
    setStatus('idle');
    setVideoUrl(null);
    setError(null);
    setCached(false);
  }, []);

  return { status, videoUrl, error, cached, generate, reset };
}
