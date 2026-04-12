'use client';

import React from 'react';
import CreatePromptForm from '@/components/features/prompt/CreatePromptForm';

interface NewPromptContainerProps {
  /** Called instead of router.push('/dashboard') when in overlay mode */
  onNavigateAway?: () => void;
}

export default function NewPromptContainer({ onNavigateAway }: NewPromptContainerProps = {}) {
  const [isRecording, setIsRecording] = React.useState(false);

  return (
    <div data-recording={isRecording}>
      <CreatePromptForm
        onRecordingStatusChange={setIsRecording}
        onNavigateAway={onNavigateAway}
      />
    </div>
  );
}
