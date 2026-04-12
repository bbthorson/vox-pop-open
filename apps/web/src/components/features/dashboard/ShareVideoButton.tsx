'use client';

import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Video, Loader2, Download, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useVideoGeneration } from '@/hooks/use-video-generation';
import type { AspectRatio } from '@/lib/video/generate-video';

interface ShareVideoButtonProps {
  entityType: 'prompt' | 'reply';
  entityId: string;
  /** Whether the entity has audio (no audio = no video possible) */
  hasAudio: boolean;
}

/**
 * ShareVideoButton — Dashboard button that generates a branded waveform video
 * for sharing on social platforms.
 *
 * Opens a dialog with aspect ratio options and generation status.
 * The video is generated via the `generateSocialVideo` Cloud Function
 * (hosted/paid feature, not open-core).
 */
export function ShareVideoButton({
  entityType,
  entityId,
  hasAudio,
}: ShareVideoButtonProps) {
  const { status, videoUrl, error, cached, generate, reset } = useVideoGeneration();

  const handleGenerate = async (aspectRatio: AspectRatio) => {
    await generate(entityType, entityId, aspectRatio);
  };

  if (!hasAudio) return null;

  return (
    <Dialog onOpenChange={(open) => { if (!open) reset(); }}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          title="Generate Share Video"
          aria-label="Generate Share Video"
        >
          <Video className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Share Video</DialogTitle>
          <DialogDescription>
            Generate a branded waveform video for social media.
          </DialogDescription>
        </DialogHeader>

        <AnimatePresence mode="wait">
          {status === 'idle' && (
            <AspectRatioSelector onSelect={handleGenerate} />
          )}

          {status === 'generating' && (
            <StatusDisplay
              key="generating"
              icon={<Loader2 className="h-8 w-8 text-primary animate-spin" />}
              message="Generating video..."
              detail="This may take up to a minute."
            />
          )}

          {status === 'complete' && videoUrl && (
            <CompleteDisplay
              key="complete"
              videoUrl={videoUrl}
              cached={cached}
            />
          )}

          {status === 'error' && (
            <ErrorDisplay
              key="error"
              error={error}
              onRetry={() => { reset(); }}
            />
          )}
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// Sub-components
// =============================================================================

function AspectRatioSelector({
  onSelect,
}: {
  onSelect: (ratio: AspectRatio) => void;
}) {
  const options: { ratio: AspectRatio; label: string; desc: string }[] = [
    { ratio: '9:16', label: '9:16', desc: 'Stories / Reels' },
    { ratio: '1:1', label: '1:1', desc: 'Feed posts' },
    { ratio: '16:9', label: '16:9', desc: 'YouTube / X' },
  ];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="flex flex-col gap-2"
    >
      <p className="text-sm text-muted-foreground mb-1">Choose aspect ratio:</p>
      {options.map((opt) => (
        <Button
          key={opt.ratio}
          variant="outline"
          className="justify-between h-auto py-3"
          onClick={() => onSelect(opt.ratio)}
        >
          <span className="font-medium">{opt.label}</span>
          <span className="text-xs text-muted-foreground">{opt.desc}</span>
        </Button>
      ))}
    </motion.div>
  );
}

function StatusDisplay({
  icon,
  message,
  detail,
}: {
  icon: React.ReactNode;
  message: string;
  detail?: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="flex flex-col items-center gap-3 py-6"
    >
      {icon}
      <p className="text-sm font-medium">{message}</p>
      {detail && (
        <p className="text-xs text-muted-foreground">{detail}</p>
      )}
    </motion.div>
  );
}

function CompleteDisplay({
  videoUrl,
  cached,
}: {
  videoUrl: string;
  cached: boolean;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="flex flex-col items-center gap-4 py-4"
    >
      {/* Video preview */}
      <video
        src={videoUrl}
        controls
        className="w-full max-h-[300px] rounded-lg bg-black"
        preload="metadata"
      />

      {cached && (
        <p className="text-xs text-muted-foreground">
          Using previously generated video.
        </p>
      )}

      <Button asChild className="w-full">
        <a href={videoUrl} download target="_blank" rel="noopener noreferrer">
          <Download className="h-4 w-4 mr-2" />
          Download Video
        </a>
      </Button>
    </motion.div>
  );
}

function ErrorDisplay({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="flex flex-col items-center gap-3 py-6"
    >
      <p className="text-sm text-destructive font-medium">Generation failed</p>
      {error && (
        <p className="text-xs text-muted-foreground text-center max-w-[250px]">
          {error}
        </p>
      )}
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RotateCcw className="h-4 w-4 mr-2" />
        Try Again
      </Button>
    </motion.div>
  );
}
