"use client";

import React from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { usePromptCreation } from "@/hooks/use-prompt-creation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { DotMark } from "@vox-pop/embed-ui";
import { RecordingContent, type RecordPhase } from "@/components/audio/RecordingContent";
import { AlertCircle, Loader2 } from "lucide-react";
import { cn, formatDuration } from "@/lib/utils";
import { TIMING } from "@/config/timing";
import { useSpeechRecognition } from "@/hooks/use-speech-recognition";
import { generatePromptTitle } from "@/lib/ai/generate-prompt-title";

interface CreatePromptFormProps {
  onRecordingStatusChange?: (isRecording: boolean) => void;
  /** Called instead of router.push('/dashboard') when in overlay mode */
  onNavigateAway?: () => void;
}

export default function CreatePromptForm({
  onRecordingStatusChange,
  onNavigateAway,
}: CreatePromptFormProps = {}) {
  const { state, actions } = usePromptCreation({ onNavigateAway });
  const [permissionError, setPermissionError] = React.useState<string | null>(null);

  const {
    audioBlob,
    isLoading,
    title,
    description,
    error,
    promptSubmitted,
    publishToAtproto,
  } = state;
  const {
    setAudioBlob,
    setTitle,
    setDescription,
    setPublishToAtproto,
    handleSubmitPrompt,
  } = actions;

  // --- Draft Persistence ---
  React.useEffect(() => {
    const savedDraft = sessionStorage.getItem("createPromptDraft");
    if (savedDraft) {
      try {
        const { title: savedTitle, description: savedDescription } = JSON.parse(savedDraft);
        if (savedTitle) setTitle(savedTitle);
        if (savedDescription) setDescription(savedDescription);
      } catch (e) {
        console.error("Failed to parse draft:", e);
      }
    }
    import("idb-keyval").then(async ({ get }) => {
      const savedAudio = await get("createPromptAudioDraft");
      if (savedAudio && savedAudio instanceof Blob) {
        setAudioBlob(savedAudio);
      }
    });
  }, [setTitle, setDescription, setAudioBlob]);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      sessionStorage.setItem("createPromptDraft", JSON.stringify({ title, description }));
    }, TIMING.NOTES_DEBOUNCE);
    return () => clearTimeout(timer);
  }, [title, description]);

  React.useEffect(() => {
    if (audioBlob) {
      import("idb-keyval").then(({ set }) => set("createPromptAudioDraft", audioBlob));
    }
  }, [audioBlob]);

  React.useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // Suppress the dialog once the save has succeeded. We deliberately
      // do NOT suppress it during the active upload window (`isLoading`)
      // — the audio is in flight at that point, and a tab close / hard
      // reload would abort the upload and lose the user's recording.
      // The save-first flow already prevents the original Bug 3 scenario
      // (router.push during upload) since `router.push` only runs after
      // PROMPT_SUBMITTED flips this branch to `return`. See PR #514 / #515.
      if (promptSubmitted) return;
      if (audioBlob || title || description) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [audioBlob, title, description, promptSubmitted]);

  const [isRecording, setIsRecording] = React.useState(false);
  const [recordPhase, setRecordPhase] = React.useState<RecordPhase>('idle');
  const [recordingSeconds, setRecordingSeconds] = React.useState(0);

  // --- Speech-to-text autofill ---
  // Capture the transcript live alongside MediaRecorder. When recording stops,
  // populate the description (always replace, per product spec) and try the
  // Chrome on-device Prompt API for a title — gracefully no-ops if unsupported.
  const { supported: sttSupported, isListening, start: startSTT, stop: stopSTT } =
    useSpeechRecognition({
      onFinal: (transcript) => {
        setDescription(transcript);
        generatePromptTitle(transcript).then((generated) => {
          if (generated) setTitle(generated);
        });
      },
    });

  React.useEffect(() => {
    if (!sttSupported) return;
    if (isRecording && !isListening) startSTT();
    if (!isRecording && isListening) stopSTT();
  }, [isRecording, isListening, sttSupported, startSTT, stopSTT]);

  // --- Submit ---
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleSubmitPrompt();
  };

  const reducedMotion = useReducedMotion() ?? false;

  if (promptSubmitted) return null;

  const canSubmit = !!audioBlob && title.trim().length >= 3 && !isLoading && !isRecording;

  // Two-stage flow: the dot owns the screen while capturing (idle/recording),
  // and the detail form is revealed only once a recording exists (review).
  // Gate on `audioBlob` too — a restored draft mounts RecordingContent straight
  // into 'review' without firing onPhaseChange, so recordPhase alone would
  // still read 'idle' (RecordingContent now also emits its initial phase on
  // mount, but the audioBlob check is the robust belt-and-suspenders).
  const showDetails = recordPhase === "review" || !!audioBlob;

  return (
    <form
      onSubmit={handleSubmit}
      className="w-full max-w-lg mx-auto px-4 py-8 space-y-8 animate-fade-in"
      data-testid="create-prompt-container"
    >
      {/* Heading */}
      <h1 className="text-2xl font-bold text-center">New Prompt</h1>

      {/* Errors */}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {permissionError && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Microphone Access Denied</AlertTitle>
          <AlertDescription>
            <span>{permissionError}</span>
          </AlertDescription>
        </Alert>
      )}

      {/* Record Dot.
          Capture stage (idle/recording): the dot is large and vertically
          centered — it owns the recording area. Detail stage (review): it
          shrinks to make room for the form revealed below. The size animates
          via a CSS transition on the wrapper rather than Framer `layout` —
          DotMark deliberately disables `layout` for fluid sizing (a vmin tick
          retriggers layout measurement and cancels the inner mic's enter
          animation; see DotMark.tsx). `motion-reduce:transition-none` honors
          reduced-motion (there's no global CSS guard for it). */}
      <div
        className={cn(
          // Animate the min-height too, so discarding a recording
          // (showDetails true→false) doesn't snap the container to 55vh while
          // the detail form is still mid-exit. Both endpoints are explicit
          // lengths (min-h-0 ↔ min-h-[55vh]) — `auto` wouldn't interpolate.
          "flex flex-col items-center gap-4 transition-[min-height] duration-500 ease-in-out motion-reduce:transition-none",
          showDetails ? "min-h-0" : "min-h-[55vh] justify-center gap-6"
        )}
      >
        <div
          className={cn(
            "transition-[width,height] duration-500 ease-in-out motion-reduce:transition-none",
            showDetails ? "w-40 h-40" : "w-[min(78vw,22rem)] h-[min(78vw,22rem)]"
          )}
        >
          <DotMark variant="filled" tone="primary" className="w-full h-full">
            <RecordingContent
              onRecordingComplete={(blob) => setAudioBlob(blob)}
              onDiscard={() => setAudioBlob(null)}
              hasRecording={!!audioBlob}
              audioBlob={audioBlob}
              onRecordingStatusChange={(recording) => {
                setIsRecording(recording);
                onRecordingStatusChange?.(recording);
              }}
              onPermissionError={(err) => setPermissionError(err)}
              onPhaseChange={setRecordPhase}
              onRecordingSecondsChange={setRecordingSeconds}
            />
          </DotMark>
        </div>
        <div className="text-center">
          {/* Fixed-height timer slot — always occupies space so the helper
              text below (and everything after it) doesn't jump when recording
              starts or stops. h-7 matches the text-lg line-height. */}
          <p
            className="h-7 text-lg font-mono font-semibold text-destructive tabular-nums"
            aria-live="polite"
          >
            {recordPhase === 'recording' && isRecording
              ? formatDuration(recordingSeconds, { floor: true, padMinutes: true })
              : ''}
          </p>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {recordPhase === 'recording'
              ? 'Speak clearly. Tap to stop.'
              : recordPhase === 'review'
                ? 'Tap play to preview, or re-record.'
                : 'Tap to record.'}
          </p>
        </div>
      </div>

      {/* Detail form — revealed only once a recording exists. Field state lives
          in usePromptCreation (not local), so unmounting the inputs during the
          capture stage doesn't lose anything; speech-to-text has typically
          pre-filled Title + Description by the time this appears. */}
      <AnimatePresence>
        {showDetails && (
          <motion.div
            key="prompt-details"
            className="space-y-8"
            initial={reducedMotion ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 16 }}
            transition={{ duration: 0.35, ease: [0.4, 0, 0.2, 1] }}
          >
            {/* Title */}
            <div className="space-y-2">
              <Label htmlFor="title">
                Title <span className="text-destructive">*</span>
              </Label>
              <Input
                id="title"
                data-testid="prompt-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="E.g., What inspired you to start your business?"
                maxLength={80}
                className={cn(
                  title.length > 0 && title.length < 3 && "border-destructive focus-visible:ring-destructive"
                )}
                aria-invalid={title.length > 0 && title.length < 3}
              />
              <div className="flex justify-between">
                {title.length > 0 && title.length < 3 ? (
                  <p className="text-sm text-destructive" role="alert">At least 3 characters</p>
                ) : <span />}
                <span className={cn("text-xs", title.length >= 72 ? "text-warning" : "text-muted-foreground")}>
                  {title.length}/80
                </span>
              </div>
            </div>

            {/* Description */}
            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                data-testid="prompt-description-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add context (optional)..."
                maxLength={200}
                className="min-h-[80px] resize-none"
              />
              <div className="flex justify-end">
                <span className={cn("text-xs", description.length >= 180 ? "text-warning" : "text-muted-foreground")}>
                  {description.length}/200
                </span>
              </div>
            </div>

            {/*
              AT Protocol publish opt-in. Always visible — the form doesn't
              block on knowing whether the viewer has a linked identity (no
              need to round-trip /users/me at mount). If unconnected, the
              /atproto/publish-prompt route returns 409 and a warning toast
              surfaces; the prompt itself still saves successfully.
            */}
            <div className="pt-2">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={publishToAtproto}
                  onChange={(e) => setPublishToAtproto(e.target.checked)}
                  disabled={isLoading}
                  className="mt-1 h-4 w-4 rounded border-border accent-primary"
                  data-testid="prompt-publish-atproto-input"
                />
                <div>
                  <p className="text-sm font-medium text-foreground">Publish to AT Protocol</p>
                  <p className="text-xs text-muted-foreground">
                    Mirror this prompt to your linked Bluesky identity (requires connecting in <span className="italic">Settings → Connections</span>). Failures don&apos;t affect the local prompt.
                  </p>
                </div>
              </label>
            </div>

            {/* Submit */}
            <Button
              type="submit"
              data-testid="prompt-submit-button"
              disabled={!canSubmit}
              className="w-full h-12 text-base"
            >
              {isLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Publishing...
                </>
              ) : (
                "Publish"
              )}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </form>
  );
}
