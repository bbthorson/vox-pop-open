"use client";

import React from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { usePromptCreation } from "@/hooks/use-prompt-creation";
import { useViewerTier } from "@/hooks/use-viewer-tier";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { FeatureUpsell } from "@/components/features/billing/FeatureUpsell";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Input } from "@vox-pop/ui/components/ui/input";
import { CharacterCount, Field } from "@vox-pop/ui/components/ui/field";
import { Textarea } from "@vox-pop/ui/components/ui/textarea";
import { Alert, AlertDescription, AlertTitle } from "@vox-pop/ui/components/ui/alert";
import {
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    RecordingContent,
    type RecordPhase,
} from "@vox-pop/brand-ui";
import { AlertCircle, Loader2 } from "lucide-react";
import { cn } from "@vox-pop/ui/lib/utils";
import { TIMING } from "@/config/timing";
import { useSpeechRecognition } from "@/hooks/use-speech-recognition";
import { generatePromptTitle } from "@/lib/ai/generate-prompt-title";
import { PROMPT_MAX_DURATION_MS } from "shared/types/audio-limits";
import { useAuthedQuery } from "@/hooks/use-authed-query";
import { useAuthenticatedApi } from "@vox-pop/web-auth/components/auth/use-authenticated-api";

/** The take limit, in whole seconds, as the recorder's clock counts it. */
const LIMIT_SECONDS = Math.round(PROMPT_MAX_DURATION_MS / 1000);
/** When the clock turns into a countdown. */
const WARN_SECONDS = 10;

/** `m:ss`. */
function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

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
  // Why the recorder ended a take on its own (screen locked, mic lost). Not an
  // error: the take is still in review.
  const [recorderNotice, setRecorderNotice] = React.useState<string | null>(null);

  const {
    audioBlob,
    isLoading,
    title,
    description,
    error,
    promptSubmitted,
    denoise,
    listed,
    orgId,
  } = state;
  const {
    setAudioBlob,
    setTitle,
    setDescription,
    setDenoise,
    setListed,
    setOrgId,
    handleSubmitPrompt,
  } = actions;

  // "Post as": the viewer's organizations. Defaults to the org named by
  // `?org=` (set by the new-prompt links in an org's dashboard), honoured only
  // for an org the viewer belongs to. The BFF checks membership again on create.
  const authenticatedApi = useAuthenticatedApi();
  const { data: orgs = [] } = useAuthedQuery({
    queryKey: ["my-organizations"],
    queryFn: async () =>
      (await authenticatedApi.getData<{ record: { id: string; name: string } }[]>("/organizations")) ?? [],
  });
  const defaultedOrg = React.useRef(false);
  React.useEffect(() => {
    if (defaultedOrg.current || orgs.length === 0) return;
    defaultedOrg.current = true;
    const requested = new URLSearchParams(window.location.search).get("org");
    if (requested && orgs.some((o) => o.record.id === requested)) setOrgId(requested);
  }, [orgs, setOrgId]);
  // Copy, not a gate: noise removal is free, and the BFF picks the denoiser
  // from the plan (`apps/vox-pop-api/src/lib/denoise-class.ts`). The tier only
  // decides the caption, and whether to offer voice isolation as an upgrade.
  const { isCreatorPro, isLoading: tierLoading } = useViewerTier();
  // Whether the chosen org lets its prompts be unlisted. Until it answers the
  // choice is not offered, so nobody unticks a box the BFF will refuse.
  const { data: orgSettings } = useOrgSettings(orgId);
  const orgAllowsUnlisting = orgSettings?.allowMemberUnlisting === true;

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
  // --- Time left on a take ---
  // The recorder stops a take at PROMPT_MAX_DURATION_MS on its own. Without a
  // clock that came with no warning: a creator mid-sentence at 1:30 was simply
  // cut off. So the caption shows the clock while recording, turns into a
  // countdown for the last WARN_SECONDS, and a take that ran to the limit says
  // so in review. apps/mobile's RecordingPanel already does the same.
  const [recordingSeconds, setRecordingSeconds] = React.useState(0);
  const longestSecondsThisTake = React.useRef(0);
  const [hitLimit, setHitLimit] = React.useState(false);
  // Stable: the recorder re-emits its count whenever this identity changes.
  const handleRecordingSeconds = React.useCallback((seconds: number) => {
    setRecordingSeconds(seconds);
    if (seconds > longestSecondsThisTake.current) longestSecondsThisTake.current = seconds;
  }, []);
  // Explicit gate: the detail form only reveals after the user taps Accept
  // in the dot review phase, not automatically on recording stop. This keeps
  // the dot-first flow intentional — record → preview → commit → fill title.
  const [formVisible, setFormVisible] = React.useState(false);

  // --- Title suggestion ---
  // Capture a live transcript alongside MediaRecorder, only as input for a
  // suggested title (Chrome's on-device Prompt API; no-ops if unsupported). A
  // new take replaces a title that is still the previous suggestion, but never
  // one the creator typed or changed.
  //
  // The transcript itself is NOT written anywhere. It used to replace the
  // description, which conflated two things — the description is the creator's
  // own framing, the transcript is a fact about the audio — and overflowed the
  // 200-character field for any take longer than ~25 seconds, forcing an edit
  // in a flow that has none. The real transcript is Antiphony's: the BFF opts
  // every prompt into transcription (`POST /api/v1/prompts`).
  // Latest title for the async suggestion callback to compare against.
  const titleRef = React.useRef(title);
  React.useEffect(() => {
    titleRef.current = title;
  }, [title]);
  const lastSuggestedTitle = React.useRef<string | null>(null);
  const { supported: sttSupported, isListening, start: startSTT, stop: stopSTT } =
    useSpeechRecognition({
      onFinal: (transcript) => {
        generatePromptTitle(transcript).then((generated) => {
          if (!generated) return;
          const current = titleRef.current.trim();
          if (current.length > 0 && current !== lastSuggestedTitle.current) return;
          lastSuggestedTitle.current = generated;
          setTitle(generated);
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
  const secondsLeft = Math.max(0, LIMIT_SECONDS - recordingSeconds);

  // Form reveals only after the user explicitly taps Accept in the dot, or if a
  // draft with both audio and text is restored (the text fields were already
  // filled, so the user gets straight back to the publish step).
  const showDetails = formVisible || (!!audioBlob && ((title?.length ?? 0) > 0 || (description?.length ?? 0) > 0));

  return (
    <form
      onSubmit={handleSubmit}
      className="w-full max-w-lg mx-auto px-4 py-8 space-y-8 animate-fade-in"
      data-testid="create-prompt-container"
    >
      {/* Heading. Editorial typography from `@vox-pop/brand-ui` — the same
          `EditorialDisplay`/`EditorialLede` pair the public prompt page sets its
          question in, so composing a prompt reads like the page it produces.
          The components are register-agnostic (semantic tokens from
          `@vox-pop/design-tokens`), so here they resolve to the workspace
          register — apps/web never adopts `.theme-editorial` itself
          (`specs/design-system-public.md` § 1). */}
      <header className="text-center flex flex-col items-center gap-1">
        <EditorialDisplay as="h1">
          New prompt
        </EditorialDisplay>
        {!showDetails && (
          <EditorialLede className="text-sm md:text-base">
            Ask your audience a question. They answer in their own voice.
          </EditorialLede>
        )}
      </header>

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
          <AlertTitle>Microphone access denied</AlertTitle>
          <AlertDescription>
            <span>{permissionError}</span>
          </AlertDescription>
        </Alert>
      )}
      {hitLimit && recordPhase === 'review' && !recorderNotice && (
        <Alert data-testid="prompt-limit-notice">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Recording stopped at {formatClock(LIMIT_SECONDS)}</AlertTitle>
          <AlertDescription>
            <span>
              That is the longest a prompt can be. Listen back to check it ends where you
              want, or re-record a shorter take.
            </span>
          </AlertDescription>
        </Alert>
      )}
      {recorderNotice && (
        <Alert data-testid="recorder-notice">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Recording stopped</AlertTitle>
          <AlertDescription>
            <span>{recorderNotice}</span>
          </AlertDescription>
        </Alert>
      )}

      {/* Record Dot.
          Capture stage (idle/recording): the dot is large and vertically
          centered — it owns the recording area. Detail stage (review): it
          shrinks to make room for the form revealed below. The size animates
          via a CSS transition on the dot rather than Framer `layout` —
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
        <div>
          {/* RecordingContent owns its own DotMark (ring→filled) so the review
              discard/accept controls render OUTSIDE the circle — consistent with
              ReplyDot. Don't wrap it in another DotMark.

              Size the dot with EXPLICIT lengths on `dotClassName`, the way
              `PublicPrompt` sizes `ReplyDot`. It used to be `w-full h-full`
              against a sized wrapper div, which silently collapsed: between the
              wrapper and the `DotMark` sit RecordingContent's own flank-cluster
              and `motion.div`, both auto-width, and a percentage against an
              auto-sized parent resolves to the *content* size. The 352px wrapper
              held an 84px dot — exactly the opaque record button plus its border,
              which is why `CaptureSweep` and `HairlineRipple` were invisible here
              (tech-debt #3's "the DotMark is only 80px" — archived to
              docs/archive/tech-debt-resolved-2026H1.md). Measured 2026-07-26. */}
          <RecordingContent
            // A prompt is a question; 90s is the cap. See
            // `shared/types/audio-limits` for why, and for the four other
            // surfaces that read the same numbers.
            maxDurationMs={PROMPT_MAX_DURATION_MS}
            dotClassName={cn(
              "transition-[width,height] duration-500 ease-in-out motion-reduce:transition-none",
              showDetails ? "size-40" : "size-[min(78vw,22rem)]"
            )}
            dotTone="primary"
            // No in-dot label here, deliberately. The public page's LISTEN /
            // REPLY labels disambiguate *two* dots; this screen has one, and the
            // caption below already carries live state ("Tap to record." →
            // "Speak clearly. Tap to stop."). A static RECORD label was tried
            // and dropped: it duplicated the caption at rest, went stale during
            // the recording phase, and sat right where CaptureSweep animates.
            onRecordingComplete={(blob) => setAudioBlob(blob)}
            onAccept={() => setFormVisible(true)}
            acceptLabel="Continue to publishing"
            acceptIcon="continue"
            // A retake is this flow's only edit, so the flank says so.
            discardStyle="rerecord"
            onDiscard={() => {
              setAudioBlob(null);
              setFormVisible(false);
              setHitLimit(false);
              // Clear the persisted audio draft so a discarded recording doesn't
              // resurrect on refresh. Done here (explicit user discard) rather
              // than in the audioBlob effect, which would also fire on mount —
              // before the restore effect reads the saved draft.
              import("idb-keyval").then(({ del }) => del("createPromptAudioDraft")).catch(() => {});
            }}
            hasRecording={!!audioBlob}
            audioBlob={audioBlob}
            onRecordingStatusChange={(recording) => {
              setIsRecording(recording);
              if (recording) {
                longestSecondsThisTake.current = 0;
                setHitLimit(false);
              } else {
                // The kit reports whole seconds and stops on the tick that
                // crosses the cap, so the last value seen is LIMIT - 1.
                setHitLimit(longestSecondsThisTake.current >= LIMIT_SECONDS - 1);
              }
              onRecordingStatusChange?.(recording);
            }}
            onRecordingSecondsChange={handleRecordingSeconds}
            onPermissionError={(err) => setPermissionError(err)}
            onNotice={setRecorderNotice}
            onPhaseChange={setRecordPhase}
          />
        </div>
        <div className="text-center space-y-1">
          {recordPhase === 'recording' && (
            // The clock is visual only (aria-hidden): announced every second
            // it would talk over the take being recorded. The warning below is
            // one fixed sentence, so the live caption announces it once.
            <p
              aria-hidden="true"
              data-testid="prompt-recording-clock"
              className={cn(
                "font-mono text-sm tabular-nums",
                secondsLeft <= WARN_SECONDS ? "text-primary" : "text-muted-foreground"
              )}
            >
              {formatClock(recordingSeconds)} / {formatClock(LIMIT_SECONDS)}
            </p>
          )}
          <EditorialMeta as="p" aria-live="polite" data-testid="prompt-record-caption">
            {recordPhase === 'recording'
              ? secondsLeft <= WARN_SECONDS
                ? `Almost out of time. Recording stops at ${formatClock(LIMIT_SECONDS)}.`
                : 'Speak clearly. Tap to stop.'
              : recordPhase === 'review'
                ? 'Listen back. Re-record, or continue.'
                : 'Tap to record.'}
          </EditorialMeta>
        </div>
      </div>

      {/* Detail form — revealed only once a recording exists. Field state lives
          in usePromptCreation (not local), so unmounting the inputs during the
          capture stage doesn't lose anything; the on-device model has typically
          suggested a Title by the time this appears (Chrome only). */}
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
            {/* "Your question", not "Title": the public page sets this in
                display type as THE question, and naming it so steers the
                creator toward asking one. */}
            <Field
              label="Your question"
              htmlFor="title"
              help={<CharacterCount value={title} max={80} />}
              error={title.length > 0 && title.trim().length < 3 ? 'At least 3 characters' : undefined}
            >
              <Input
                id="title"
                data-testid="prompt-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="E.g., What inspired you to start your business?"
                maxLength={80}
                className={cn(
                  title.length > 0 && title.trim().length < 3 && "border-destructive focus-visible:ring-destructive"
                )}
                aria-invalid={title.length > 0 && title.trim().length < 3}
              />
            </Field>

            {/* Description */}
            <Field
              label="Description"
              htmlFor="description"
              optional
              help={<CharacterCount value={description} max={200} />}
            >
              <Textarea
                id="description"
                data-testid="prompt-description-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add context…"
                maxLength={200}
                className="min-h-[80px] resize-none"
              />
            </Field>

            {/* Post as yourself or as one of your organizations. Only shown
                to members of at least one org. */}
            {orgs.length > 0 && (
              <Field label="Post as" htmlFor="post-as">
                <select
                  id="post-as"
                  data-testid="prompt-post-as-input"
                  value={orgId ?? ""}
                  onChange={(e) => setOrgId(e.target.value || null)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="">Myself</option>
                  {orgs.map((o) => (
                    <option key={o.record.id} value={o.record.id}>
                      {o.record.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}

            {/* Profile listing. Ticked by default: a prompt is meant to be
                seen. Unticked publishes it unlisted (off the profile, open
                by link). Free, so no tier check. For an org prompt the
                choice is the org's: offered only when the org allows it. */}
            {orgId && !orgAllowsUnlisting ? (
              <p className="text-xs text-muted-foreground" data-testid="prompt-org-listed-note">
                Listed on the organization&apos;s profile. This organization doesn&apos;t allow unlisting prompts.
              </p>
            ) : (
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={listed}
                onChange={(e) => setListed(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-input accent-primary"
                data-testid="prompt-listed-input"
              />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {orgId ? "Show on the organization's profile" : "Show on my profile"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {listed
                    ? `Listed on ${orgId ? "the organization's" : "your"} public profile. Untick to keep it off the profile and share it only by link.`
                    : `Unlisted: off ${orgId ? "the organization's" : "your"} profile, but anyone you send the link to can open it and reply.`}
                </p>
              </div>
            </label>
            )}

            {/* Noise removal, on every plan (`audio.noise-removal`). Creator Pro's
                runs as voice isolation (`audio.voice-isolation`); everyone else
                sees that offered under the toggle. */}
            {!tierLoading && (
              <>
                <label className="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    checked={denoise}
                    onChange={(e) => setDenoise(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-input accent-primary"
                    data-testid="prompt-denoise-input"
                  />
                  <div>
                    <p className="text-sm font-medium text-foreground">Remove background noise</p>
                    <p className="text-xs text-muted-foreground">
                      {isCreatorPro
                        ? "Isolates your voice from room echo and background noise after it is published. Replies get the same."
                        : "Strips background noise from your recording after it is published. Replies get the same."}
                    </p>
                  </div>
                </label>
                {!isCreatorPro && <FeatureUpsell feature="audio.voice-isolation" variant="inline" />}
              </>
            )}

            {/* Submit */}
            <Button
              type="submit"
              data-testid="prompt-submit-button"
              isLoading={isLoading}
              disabled={!canSubmit}
              className="w-full h-12 text-base"
            >
              {isLoading ? "Publishing…" : "Publish"}
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </form>
  );
}
