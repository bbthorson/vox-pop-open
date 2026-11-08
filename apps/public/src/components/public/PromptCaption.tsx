import { useCallback, useMemo, useState } from 'react';
import { EditorialLede } from '@vox-pop/brand-ui';
import type { TranscriptSegment } from 'shared/types/audio';
import { captionAt, chunkCaptions } from 'shared/utils/captions';

/**
 * Live captions for the prompt's own audio, on the public prompt page.
 *
 * The words come from Antiphony's time-coded transcript
 * (`embed.transcript.segments`, every prompt is opted in by `POST /prompts`),
 * cut into cues by the same `shared/utils/captions` the share video uses, so
 * the page and the video caption a prompt identically.
 *
 * ## Where it sits
 *
 * In the description's slot, between the dots. The hero is pinned to one
 * viewport (`h-dvh`, overflow hidden), so a caption line *added* under the dots
 * would push the reply dot off short phones the moment playback started.
 * Instead, while the prompt plays (and while it is paused part-way), the slot
 * shows the current cue; before the first play and after the end it shows the
 * creator's description. The slot keeps two lines of height whenever there is
 * a transcript, so swapping between the two never moves the dots.
 *
 * ## Accessibility
 *
 * The visible cue is `aria-hidden`: a screen reader user is already hearing
 * the audio, and a live region re-announcing it would talk over it. They get
 * the whole transcript once, as visually hidden text, which is also the only
 * route for someone who cannot play audio at all.
 */

/**
 * Cue size, in characters. The lede is `text-base` in a column that narrows to
 * about 20rem on a small phone, which fits roughly 34 characters a line; two
 * lines keeps a cue readable at speaking pace. A character count rather than a
 * measured width: this renders on the server first, where nothing can measure,
 * and `line-clamp-2` catches the occasional wide line.
 */
const CUE_CHARS_PER_LINE = 34;
const CUE_LINES = 2;

export interface PromptCaptions {
    /** The cue to show now, or `null` when nothing is playing. */
    caption: string | null;
    /** Whether there is a transcript to caption from at all. */
    available: boolean;
    /** The full transcript text, for the visually hidden copy. */
    fullText: string;
    /** Wire to `AudioDot`'s `onProgress`. */
    onProgress: (progress: number, isPlaying: boolean, positionMs: number) => void;
    /** Wire to `AudioDot`'s `onEnded`. */
    onEnded: () => void;
}

/**
 * Caption state for one prompt. `setCaption` is called on every animation
 * frame of playback, but with the same string most of the time, which React
 * bails out of, so the page re-renders once per cue, not once per frame.
 */
export function usePromptCaptions(segments: readonly TranscriptSegment[] | undefined): PromptCaptions {
    const cues = useMemo(
        () => chunkCaptions(segments ?? [], CUE_CHARS_PER_LINE, CUE_LINES, (s) => s.length),
        [segments],
    );
    const fullText = useMemo(
        () => (segments ?? []).map((s) => s.text.trim()).filter(Boolean).join(' '),
        [segments],
    );
    // `null` = not started (or finished): show the description. A string,
    // even an empty one between cues, = playing or paused part-way.
    const [caption, setCaption] = useState<string | null>(null);

    const onProgress = useCallback(
        (_progress: number, isPlaying: boolean, positionMs: number) => {
            if (cues.length === 0) return;
            // A pause at the very start (positionMs 0) reads as "not started".
            if (!isPlaying && positionMs <= 0) return;
            setCaption(captionAt(cues, positionMs) ?? '');
        },
        [cues],
    );
    const onEnded = useCallback(() => setCaption(null), []);

    return { caption, available: cues.length > 0, fullText, onProgress, onEnded };
}

/**
 * The description slot: the current cue while the prompt plays, the creator's
 * description otherwise. Renders exactly what it did before captions existed
 * (the description, or nothing) for a prompt with no transcript.
 */
export function PromptCaptionSlot({
    captions,
    description,
}: {
    captions: PromptCaptions;
    description: string | null | undefined;
}) {
    if (!captions.available) {
        return description ? <EditorialLede>{description}</EditorialLede> : null;
    }

    const showingCaption = captions.caption !== null;
    return (
        <>
            <EditorialLede
                as="div"
                // `2lh`: two lines of this element's own line height, so the
                // slot is the same height for a one-line description, a
                // two-line cue, or the silence between cues.
                className="min-h-[2lh] line-clamp-2"
                data-testid="prompt-caption-slot"
            >
                {showingCaption ? (
                    <p
                        aria-hidden="true"
                        data-testid="prompt-caption"
                        className="text-ink-strong"
                    >
                        {captions.caption}
                    </p>
                ) : (
                    description && <p>{description}</p>
                )}
            </EditorialLede>
            <p className="sr-only" data-testid="prompt-transcript">
                Transcript: {captions.fullText}
            </p>
        </>
    );
}
