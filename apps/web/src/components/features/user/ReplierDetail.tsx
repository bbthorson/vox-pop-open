// src/components/features/user/ReplierDetail.tsx
'use client';

import React from 'react';
import type { Replier, PromptWithReplies } from 'shared/types';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import AudioPlayer from '@/components/audio/DynamicAudioPlayer';

interface ReplierDetailProps {
  replier: Replier;
  allPrompts: PromptWithReplies[];
}

/**
 * Renders the detailed view of a single replier, including their username and all their replies across all prompts.
 * @param {ReplierDetailProps} props - The props for the component, including the replier and all prompts.
 */
export default function ReplierDetail({ replier, allPrompts }: ReplierDetailProps) {
  // Filter all replies to find the ones from the selected replier
  const replierReplies = allPrompts.flatMap(prompt =>
    prompt.replies
      .filter(reply => reply.author.handle === replier.handle)
      .map(reply => ({ ...reply, promptTitle: prompt.record.title }))
  );

  return (
    <Card className="border-border bg-card/50 backdrop-blur-sm">
      <CardHeader>
        <CardTitle className="text-xl">Interaction History</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="space-y-6">
          {replierReplies.map((reply) => (
            <div key={reply.record.id} className="flex flex-col gap-2 p-4 rounded-lg bg-background border border-border">
              <div className="flex justify-between items-start">
                <h5 className="font-medium text-sm text-primary">{reply.promptTitle}</h5>
                <span className="text-xs text-muted-foreground">
                  {reply.record.createdAt ? new Date(reply.record.createdAt).toLocaleDateString() : ''}
                </span>
              </div>

              <div className="flex gap-2 my-1">
                {reply.sentiment && (
                  <span className={`text-xs px-2 py-0.5 rounded-full border ${reply.sentiment === 'Positive' ? 'border-success/30 text-success bg-success/10' :
                    reply.sentiment === 'Negative' ? 'border-destructive/30 text-destructive bg-destructive/10' :
                      'border-border text-muted-foreground bg-muted'
                    }`}>
                    {reply.sentiment}
                  </span>
                )}
                {reply.engagementScore && (
                  <span className="text-xs px-2 py-0.5 rounded-full border border-warning/30 text-warning bg-warning/10">
                    Score: {reply.engagementScore}/10
                  </span>
                )}
              </div>

              <p className="text-sm text-muted-foreground italic">
                &quot;{reply.transcription || "Audio message (no transcript)"}&quot;
              </p>

              {reply.record.audioUrl && (
                <AudioPlayer
                  audioUrl={reply.record.audioUrl}
                  peaks={reply.record.waveformPeaks}
                  className="w-full mt-2"
                  variant="minimal"
                  height={32}
                />
              )}
            </div>
          ))}
          {replierReplies.length === 0 && (
            <p className="text-muted-foreground text-center py-8">No interactions found.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
