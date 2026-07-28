'use client';

import CreatePromptForm from '@/components/features/prompt/CreatePromptForm';

interface NewPromptContainerProps {
  /** Called instead of router.push('/dashboard') when in overlay mode */
  onNavigateAway?: () => void;
}

// This used to track `isRecording` purely to set `data-recording` on a wrapper
// div, which globals.css turned into a full-card breathing glow. Both are gone
// (see globals.css), so there's nothing left to wrap. `CreatePromptForm` still
// exposes `onRecordingStatusChange` for callers that want it — this one didn't
// use the value for anything else.
export default function NewPromptContainer({ onNavigateAway }: NewPromptContainerProps = {}) {
  return <CreatePromptForm onNavigateAway={onNavigateAway} />;
}
