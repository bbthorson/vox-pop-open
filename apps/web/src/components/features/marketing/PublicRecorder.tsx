
'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dot } from '@/components/ui/Dot';
import { RecordingContent, type RecordPhase } from '@/components/audio/RecordingContent';
import { ArrowRight } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

interface PublicRecorderProps {
    onCommit: (blob: Blob) => void;
    onCancel: () => void;
    question: string;
}

export default function PublicRecorder({ onCommit, onCancel, question }: PublicRecorderProps) {
    const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [phase, setPhase] = useState<RecordPhase>('idle');
    const [isRecording, setIsRecording] = useState(false);

    return (
        <div className="bg-muted/30 border rounded-xl p-6 mt-4 animate-in fade-in zoom-in-95 duration-300">
            <div className="text-center mb-6">
                <h4 className="font-medium text-lg mb-2">Record your prompt</h4>
                <p className="text-muted-foreground text-sm italic">&quot;{question}&quot;</p>
            </div>

            {error && (
                <Alert variant="destructive" className="mb-4">
                    <AlertTitle>Microphone Access Denied</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                </Alert>
            )}

            <div className="flex flex-col items-center justify-center space-y-4">
                <Dot variant="filled" className="w-36 h-36 md:w-44 md:h-44">
                    <RecordingContent
                        onRecordingComplete={(blob) => setAudioBlob(blob)}
                        onDiscard={() => setAudioBlob(null)}
                        hasRecording={!!audioBlob}
                        audioBlob={audioBlob}
                        onRecordingStatusChange={setIsRecording}
                        onPermissionError={(err) => setError(err)}
                        onPhaseChange={setPhase}
                    />
                </Dot>

                <p className="text-sm text-muted-foreground">
                    {phase === 'recording'
                        ? 'Speak clearly. Tap to stop.'
                        : phase === 'review'
                            ? 'Tap play to preview, or re-record.'
                            : 'Tap to record'}
                </p>

                {/* Submit button appears after recording */}
                {audioBlob && !isRecording && (
                    <Button onClick={() => onCommit(audioBlob)} className="mt-2">
                        Create Prompt
                        <ArrowRight className="w-4 h-4 ml-2" />
                    </Button>
                )}

                {!isRecording && !audioBlob && (
                    <Button variant="ghost" size="sm" onClick={onCancel}>
                        Cancel
                    </Button>
                )}
            </div>
        </div>
    );
}
