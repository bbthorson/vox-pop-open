'use client';

import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { EditorialMeta, RecordingContent, type RecordPhase } from '@vox-pop/brand-ui';
import { Alert, AlertDescription } from '@vox-pop/ui/components/ui/alert';
import { Button } from '@vox-pop/ui/components/ui/button';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { REPLY_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { useSendReply } from '@/hooks/use-send-reply';

/**
 * Record a reply to someone else's prompt, from the Relationships drill-in
 * (`specs/drafts/relationship-prompt-depth.md` § 8). The reply goes into the
 * prompt's private reply space, so only its author hears it, in their Inbox.
 *
 * The recorder is brand-ui's `RecordingContent`, the one New Prompt uses, with
 * the reply length cap. Its review flank's accept button is the send.
 */
export function ReplyToTheirPrompt({ promptId, recipientLabel }: { promptId: string; recipientLabel: string }) {
    const [recording, setRecording] = useState<Blob | null>(null);
    const [phase, setPhase] = useState<RecordPhase>('idle');
    const [permissionError, setPermissionError] = useState<string | null>(null);
    /** Why the recorder ended a take on its own (screen locked, mic lost). */
    const [recorderNotice, setRecorderNotice] = useState<string | null>(null);
    const send = useSendReply(promptId);

    if (send.isSuccess) {
        return (
            <section aria-labelledby="their-prompt-reply-heading" className="space-y-3" data-testid="reply-sent">
                <MetaLabel as="h3" id="their-prompt-reply-heading">
                    Your reply
                </MetaLabel>
                <p className="text-sm flex items-center gap-2" role="status">
                    <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden />
                    Sent. {recipientLabel} will hear it in their inbox.
                </p>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                        setRecording(null);
                        send.reset();
                    }}
                >
                    Record another reply
                </Button>
            </section>
        );
    }

    const caption = send.isPending
        ? 'Sending…'
        : phase === 'recording'
          ? 'Speak clearly. Tap to stop.'
          : phase === 'review'
            ? 'Preview, send, or discard.'
            : `Tap to record a reply to ${recipientLabel}.`;

    return (
        <section aria-labelledby="their-prompt-reply-heading" className="space-y-3" data-testid="their-prompt-reply">
            <MetaLabel as="h3" id="their-prompt-reply-heading">
                Reply
            </MetaLabel>
            <div className="flex flex-col items-center gap-3">
                <RecordingContent
                    maxDurationMs={REPLY_MAX_DURATION_MS}
                    dotClassName="size-32"
                    dotTone="primary"
                    hasRecording={!!recording}
                    audioBlob={recording}
                    onRecordingComplete={(blob) => {
                        setRecording(blob);
                        send.reset();
                    }}
                    onDiscard={() => {
                        setRecording(null);
                        send.reset();
                    }}
                    onAccept={() => {
                        if (recording && !send.isPending) send.mutate(recording);
                    }}
                    acceptLabel={`Send reply to ${recipientLabel}`}
                    acceptIcon="send"
                    onPermissionError={setPermissionError}
                    onNotice={setRecorderNotice}
                    onPhaseChange={setPhase}
                />
                <EditorialMeta as="p" aria-live="polite" className="flex items-center gap-1.5">
                    {send.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                    {caption}
                </EditorialMeta>
            </div>
            {permissionError && (
                <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{permissionError}</AlertDescription>
                </Alert>
            )}
            {recorderNotice && (
                <Alert data-testid="recorder-notice">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{recorderNotice}</AlertDescription>
                </Alert>
            )}
            {send.isError && recording && (
                <Alert variant="destructive" data-testid="reply-send-error">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="flex flex-wrap items-center gap-2">
                        <span>{send.error instanceof Error && send.error.message ? send.error.message : "Couldn't send your reply."}</span>
                        <Button variant="outline" size="sm" onClick={() => send.mutate(recording)}>
                            Try again
                        </Button>
                    </AlertDescription>
                </Alert>
            )}
        </section>
    );
}
