'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Captions, Check, Copy, Download, FileText, Film, Share2, Square } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Progress } from '@vox-pop/ui/components/ui/progress';
import { Segment } from '@vox-pop/ui/components/ui/Segment';
import {
    setAudioSessionType,
    claimPlayback,
    releasePlayback,
} from '@vox-pop/brand-ui/audio-session';
import type { AuthenticatedApi } from '@vox-pop/bff-client/authenticated-client';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptPrompt } from '@vox-pop/bff-client/bff-reads';
import { ApiError } from '@vox-pop/bff-client/client';
import {
    detectShareVideoSupport,
    unsupportedMessage,
    type ShareVideoSupport,
} from '@/lib/share-video/support';
import { classifyLength, endCardLink } from '@/lib/share-video/timeline';
import {
    DEFAULT_SHARE_VIDEO_FORMAT,
    SHARE_FORMATS,
    shareVideoFormat,
    type ShareVideoFormatId,
} from '@/lib/share-video/format';
import type { ShareVideoInput, ShareVideoPhase } from '@/lib/share-video/render';
import { copyText, promptPublicUrl } from '@/lib/prompt-share';
import { segmentsToWebVtt, shareVideoAltText } from '@/lib/share-video/share-text';
import { AtmospherePostSection } from './AtmospherePostSection';

interface ShareVideoSectionProps {
    prompt: PromptView;
}

type RenderState =
    | { kind: 'idle' }
    | { kind: 'rendering'; phase: ShareVideoPhase; fraction: number }
    | {
          kind: 'done';
          url: string;
          filename: string;
          /** Kept so the Web Share API can be handed the file itself. */
          file: File;
          /** Whether this browser can share that file (decided once, at render time). */
          canShare: boolean;
          /** The shape that was rendered, which the player takes its aspect ratio from. */
          format: ShareVideoFormatId;
      }
    | { kind: 'error'; message: string };

const PHASE_LABEL: Record<ShareVideoPhase, string> = {
    preparing: 'Loading audio and fonts…',
    audio: 'Encoding audio…',
    video: 'Drawing frames…',
    finishing: 'Packing the mp4…',
};

/** Start a browser download of an object URL. */
function saveBlobUrl(url: string, filename: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

/** Fire a browser download of some text, e.g. the captions file. */
function saveTextFile(text: string, filename: string, type: string): void {
    const url = URL.createObjectURL(new Blob([text], { type }));
    saveBlobUrl(url, filename);
    // Give the browser a full second to start reading the blob before revoking.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** `AbortError` is how the share sheet reports the user dismissing it. */
function isAbortError(err: unknown): boolean {
    return typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError';
}

/** Can this browser hand `file` to the OS share sheet? */
function canShareFile(file: File): boolean {
    return (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        navigator.canShare?.({ files: [file] }) === true
    );
}

/** How long a confirmation ("Copied") stays on its button. */
const COPIED_RESET_MS = 2_000;

/**
 * Who may make a share video: the prompt's author, and only them. A prompt is
 * the creator's own voice and theirs to publish
 * (`specs/future/social-video-revival.md` § 1). Antiphony's `viewer.isAuthor`
 * is the authority; the dashboard's own-prompts read always carries it.
 */
export function canMakeShareVideo(prompt: PromptView): boolean {
    return prompt.viewerIsAuthor === true && Boolean(prompt.author?.handle);
}

/**
 * The BFF route that serves a prompt's audio bytes to its author. The bytes
 * cannot come from `record.audioUrl` directly: that is Antiphony's playback
 * route, which sends no CORS headers, so the browser may play it but not read
 * it. The BFF fetches it server-side and checks authorship first.
 */
export function promptAudioPath(promptId: string): string {
    return `/prompts/${encodeURIComponent(promptId)}/audio`;
}

/** The BFF route that serves the viewer's own avatar bytes (see `fetchAvatar`). */
export const AVATAR_PATH = '/users/me/avatar';

export function shareVideoInput(
    prompt: PromptView,
    authenticatedApi: Pick<AuthenticatedApi, 'getBlob'>,
): ShareVideoInput {
    const handle = prompt.author?.handle ?? '';
    return {
        fetchAudio: async (signal) =>
            (await authenticatedApi.getBlob(promptAudioPath(prompt.record.id), { signal })).arrayBuffer(),
        handle,
        title: prompt.record.title,
        avatarUrl: prompt.author?.avatarUrl ?? null,
        // Only the author can render, so "the author's avatar" is the viewer's own.
        fetchAvatar: async (signal) => authenticatedApi.getBlob(AVATAR_PATH, { signal }),
        waveformPeaks: prompt.record.waveformPeaks,
        segments: prompt.transcriptSegments,
        link: endCardLink(promptPublicUrl(prompt), handle),
    };
}

/** How often the dialog re-reads a prompt whose transcript is still being made. */
export const TRANSCRIPT_POLL_MS = 5_000;

/**
 * How long the dialog holds the action for a transcript that is still
 * `pending` before it stops treating that as blocking. Transcription normally
 * lands within a minute; a stage that is still pending after two is more
 * likely stuck than slow, and a creator should not be locked out of their own
 * video by it. Polling carries on past this, so captions still unlock.
 */
export const TRANSCRIPT_WAIT_TIMEOUT_MS = 120_000;

/**
 * The prompt as the share video should see it. While Antiphony's transcribe
 * stage is `pending`, a video made now would have no captions — and muted
 * autoplay makes captions most of what a viewer gets — so the action waits.
 * Rather than make the creator close and reopen the dialog, this re-reads
 * `GET /prompts/{id}` every few seconds until the stage settles, then hands
 * back the fresher prompt (with its segments). A failed read just waits for
 * the next tick.
 *
 * `requests` counts how many times the creator has asked for a transcript
 * (`POST /prompts/{id}/transcribe`). The caller overrides `prompt`'s status with
 * `pending` after each one, which starts the polling; the count is what stops an
 * older poll result (say, an earlier `failed`) from shadowing that override.
 */
export function usePromptAwaitingTranscript(
    prompt: PromptView,
    authenticatedApi: { getData: (path: string) => Promise<unknown> },
    requests = 0,
): PromptView {
    const [fresh, setFresh] = useState<{ view: PromptView; requests: number } | null>(null);
    const current = fresh?.view.record.id === prompt.record.id && fresh.requests === requests ? fresh.view : prompt;
    const pending = current.transcriptStatus === 'pending';
    const promptId = prompt.record.id;

    useEffect(() => {
        if (!pending) return;
        let live = true;
        let inFlight = false;
        let attempts = 0;
        const MAX_POLL_ATTEMPTS = 60;
        const timer = setInterval(async () => {
            if (inFlight) return;
            if (++attempts > MAX_POLL_ATTEMPTS) {
                clearInterval(timer);
                return;
            }
            inFlight = true;
            try {
                const next = adaptPrompt(
                    await authenticatedApi.getData(`/prompts/${encodeURIComponent(promptId)}`),
                );
                if (live && next) setFresh({ view: next, requests });
            } catch {
                // Try again on the next tick.
            } finally {
                inFlight = false;
            }
        }, TRANSCRIPT_POLL_MS);
        return () => {
            live = false;
            clearInterval(timer);
        };
    }, [pending, promptId, authenticatedApi, requests]);

    return current;
}

/** Where the creator's request for a transcript stands. */
type CaptionRequest = { kind: 'idle' } | { kind: 'sending' } | { kind: 'error'; message: string };

/** Says why asking for captions failed, in a sentence a creator can act on. */
function captionRequestError(err: unknown): string {
    if (err instanceof ApiError && err.status === 429) return 'Too many tries. Wait a few minutes, then try again.';
    return "Couldn't ask for captions. Try again in a minute.";
}

/**
 * "Download share video" — Phase 2 of `specs/future/social-video-revival.md`.
 *
 * Renders the prompt as an audiogram mp4 in this tab (canvas + WebCodecs +
 * an mp4 muxer, all in `@/lib/share-video`) and hands the creator the file to
 * post themselves. The one server-side piece is the audio: the BFF's
 * author-only `GET /prompts/{id}/audio` fetches it from Antiphony, because the
 * browser cannot read Antiphony's audio route cross-origin. No queue, no gate
 * (§ 9 — a client-side render has no per-unit cost to charge for).
 *
 * The encoder and muxer are only touched when the creator presses the button;
 * `render.ts` (and the muxer it dynamically imports) stays out of the dialog's
 * bundle until then.
 */
export function ShareVideoSection({ prompt: openedWith }: ShareVideoSectionProps) {
    const authenticatedApi = useAuthenticatedApi();
    // How many times the creator has asked for captions on this prompt, and
    // whether the last ask was accepted. An accepted ask shows the prompt as
    // `pending`, which hands the rest (polling, the wait, the unlock) to the
    // path a freshly recorded prompt already takes.
    const [captionRequests, setCaptionRequests] = useState(0);
    const [captionAsked, setCaptionAsked] = useState(false);
    const [captionRequest, setCaptionRequest] = useState<CaptionRequest>({ kind: 'idle' });
    const asked = useMemo<PromptView>(
        () => (captionAsked ? { ...openedWith, transcriptStatus: 'pending' } : openedWith),
        [openedWith, captionAsked],
    );
    const prompt = usePromptAwaitingTranscript(asked, authenticatedApi, captionRequests);
    // The frame shape to make. Support is probed per shape (a browser may encode
    // the square but not 720x1280), and the answer is kept with the shape it was
    // for, so a change reads as "not yet known" until its probe lands.
    const [formatId, setFormatId] = useState<ShareVideoFormatId>(DEFAULT_SHARE_VIDEO_FORMAT);
    const [probed, setProbed] = useState<{ format: ShareVideoFormatId; result: ShareVideoSupport } | null>(null);
    const support = probed?.format === formatId ? probed.result : null;
    const format = shareVideoFormat(formatId);
    const [state, setState] = useState<RenderState>({ kind: 'idle' });
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    const objectUrlRef = useRef<string | null>(null);
    // Set once the creator chooses not to wait, or the wait has run out. Each is
    // keyed by the request count it happened under, so asking for captions
    // starts a fresh wait: the timeout runs from the request, not from mount.
    const [skippedWaitFor, setSkippedWaitFor] = useState<number | null>(null);
    const [waitedLongFor, setWaitedLongFor] = useState<number | null>(null);
    const skipCaptionWait = skippedWaitFor === captionRequests;
    const waitedLong = waitedLongFor === captionRequests;
    const [altState, setAltState] = useState<'idle' | 'copied' | 'error'>('idle');
    const [shareNote, setShareNote] = useState<string | null>(null);
    const altTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const videoPlaybackTokenRef = useRef<object | null>(null);

    useEffect(() => {
        const timer = setTimeout(() => setWaitedLongFor(captionRequests), TRANSCRIPT_WAIT_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [captionRequests]);

    useEffect(() => {
        let live = true;
        detectShareVideoSupport(undefined, formatId).then((result) => {
            if (live) setProbed({ format: formatId, result });
        });
        return () => {
            live = false;
        };
    }, [formatId]);

    // Closing the dialog unmounts this section: stop any render in flight and
    // release the finished file.
    useEffect(
        () => () => {
            releasePlayback(videoPlaybackTokenRef.current);
            videoPlaybackTokenRef.current = null;
            abortRef.current?.abort();
            if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
            if (altTimerRef.current) clearTimeout(altTimerRef.current);
        },
        [],
    );

    const rendering = state.kind === 'rendering';
    const length = classifyLength(prompt.durationMs);
    const hasAudio = Boolean(prompt.record.audioUrl);
    const hasCaptions = (prompt.transcriptSegments?.length ?? 0) > 0;
    const captionsPending = prompt.transcriptStatus === 'pending';
    // Pending only blocks until the creator opts out or the wait times out.
    const transcribing = captionsPending && !skipCaptionWait && !waitedLong;

    const start = useCallback(async () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        abortRef.current?.abort();
        if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setShareNote(null);
        setAltState('idle');
        setState({ kind: 'rendering', phase: 'preparing', fraction: 0 });

        try {
            const { renderShareVideo, shareVideoFilename } = await import('@/lib/share-video/render');
            const input = shareVideoInput(prompt, authenticatedApi);
            const blob = await renderShareVideo(input, {
                canvas,
                signal: controller.signal,
                format: formatId,
                onProgress: ({ phase, fraction }) => {
                    if (!controller.signal.aborted) setState({ kind: 'rendering', phase, fraction });
                },
            });
            if (controller.signal.aborted) return;
            const filename = shareVideoFilename(input.handle, input.title, formatId);
            const file = new File([blob], filename, { type: 'video/mp4' });
            const url = URL.createObjectURL(file);
            objectUrlRef.current = url;
            const canShare = canShareFile(file);
            setState({ kind: 'done', url, filename, file, canShare, format: formatId });
            // Where the browser can share the file (mostly phones), an
            // unrequested download on top of the share sheet is noise: show the
            // player with Share / Save and let the creator choose. Everywhere
            // else the download is the whole point, so it still happens at once.
            if (!canShare) saveBlobUrl(url, filename);
        } catch (err) {
            if (controller.signal.aborted) {
                setState({ kind: 'idle' });
                return;
            }
            const message =
                err instanceof Error && err.name === 'ShareVideoError'
                    ? err.message
                    : 'Something went wrong making the video.';
            setState({ kind: 'error', message });
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
        }
    }, [prompt, authenticatedApi, formatId]);

    const stop = () => abortRef.current?.abort();

    // A finished video is of the old shape, so choosing another goes back to
    // "make it" rather than leaving a stale player beside the new choice.
    const chooseFormat = (next: ShareVideoFormatId) => {
        if (next === formatId) return;
        setFormatId(next);
        if (state.kind === 'done' || state.kind === 'error') {
            if (objectUrlRef.current) {
                URL.revokeObjectURL(objectUrlRef.current);
                objectUrlRef.current = null;
            }
            setShareNote(null);
            setAltState('idle');
            setState({ kind: 'idle' });
        }
    };

    const skipCaptionsAndStart = () => {
        setSkippedWaitFor(captionRequests);
        void start();
    };

    // Asks Antiphony (through the BFF) to transcribe this prompt, for the ones
    // recorded before transcription was requested at creation. The button is
    // disabled while the ask is in flight, so a double press sends one request.
    const requestCaptions = async () => {
        if (captionRequest.kind === 'sending') return;
        setCaptionRequest({ kind: 'sending' });
        try {
            const { transcriptStatus } = await authenticatedApi.postData<{ transcriptStatus: string }>(
                `/prompts/${encodeURIComponent(prompt.record.id)}/transcribe`,
            );
            // `ready` means a transcript already exists that this view has not
            // read; polling fetches it, the same as for `pending`.
            if (transcriptStatus !== 'pending' && transcriptStatus !== 'ready') {
                setCaptionRequest({ kind: 'error', message: "Couldn't make captions for this prompt." });
                return;
            }
            setCaptionAsked(true);
            setCaptionRequests((n) => n + 1);
            setCaptionRequest({ kind: 'idle' });
        } catch (err) {
            setCaptionRequest({ kind: 'error', message: captionRequestError(err) });
        }
    };

    const share = async (done: Extract<RenderState, { kind: 'done' }>) => {
        setShareNote(null);
        try {
            await navigator.share({
                files: [done.file],
                title: prompt.record.title,
                text: `${prompt.record.title}\n${promptPublicUrl(prompt)}`,
            });
        } catch (err) {
            // Dismissing the share sheet is a choice, not a failure.
            if (isAbortError(err)) return;
            saveBlobUrl(done.url, done.filename);
            setShareNote("Sharing didn't work here, so the video was saved to your device instead.");
        }
    };

    const copyAltText = async () => {
        const outcome = await copyText(shareVideoAltText(prompt.record.title, prompt.transcription));
        setAltState(outcome === 'copied' ? 'copied' : 'error');
        if (altTimerRef.current) clearTimeout(altTimerRef.current);
        altTimerRef.current = setTimeout(() => setAltState('idle'), COPIED_RESET_MS);
    };

    const downloadCaptions = (filename: string) => {
        saveTextFile(
            segmentsToWebVtt(prompt.transcriptSegments),
            filename.replace(/\.mp4$/i, '') + '.vtt',
            'text/vtt',
        );
    };

    // Why the action is unavailable, if it is. Explained rather than hidden, so
    // a creator on an unsupported browser learns where it will work. Facts
    // about the prompt come first: switching browsers would not fix those.
    const baseBlockedReason: string | null = !hasAudio
        ? "This prompt's audio isn't ready yet."
        : length.kind === 'too-long'
          ? 'This prompt is too long for a social video. Prompts recorded today are capped at 90 seconds.'
          : support && !support.ok
            ? unsupportedMessage(support.reason)
            : null;
    const blockedReason: string | null =
        baseBlockedReason ??
        (transcribing
            ? 'The captions are still being made from the transcript. This unlocks by itself, usually within a minute.'
            : null);

    const percent = rendering ? Math.round(state.fraction * 100) : 0;

    return (
        <div className="space-y-2" data-testid="share-video-section">
            <p className="text-sm font-medium leading-none">Video for social posts</p>
            <p className="text-sm text-muted-foreground">
                A video of this prompt with captions, made in your browser, in the shape
                you pick. Post it wherever you like, and put the link in your post.
            </p>

            {/* A disabled fieldset disables the radios inside it, which the
                shared Segment has no prop for. */}
            <fieldset disabled={rendering} className="space-y-1 border-0 p-0 m-0" data-testid="share-video-format">
                <Segment
                    ariaLabel="Video shape"
                    options={SHARE_FORMATS.map((f) => ({ value: f.id, label: `${f.label} ${f.aspect}` }))}
                    value={formatId}
                    onChange={chooseFormat}
                />
                <p className="text-xs text-muted-foreground" data-testid="share-video-format-hint">
                    {format.hint}
                </p>
            </fieldset>

            {length.kind === 'long' && !blockedReason && (
                <p className="text-sm text-muted-foreground" data-testid="share-video-long">
                    This prompt runs longer than 90 seconds, so the video may be longer than
                    some networks accept. Check before you post.
                </p>
            )}
            {captionsPending && waitedLong && !baseBlockedReason && state.kind === 'idle' && (
                <p className="text-sm text-muted-foreground" data-testid="share-video-slow">
                    The captions are taking longer than usual. You can make the video now
                    without them, or wait.
                </p>
            )}
            {!hasCaptions && !captionsPending && !blockedReason && (
                <div className="space-y-2">
                    <p className="text-sm text-muted-foreground" data-testid="share-video-no-captions">
                        {prompt.transcriptStatus === 'failed'
                            ? "This prompt's transcript couldn't be made, so the video will have no captions."
                            : 'This prompt has no transcript, so the video will have no captions.'}
                    </p>
                    {prompt.transcriptStatus !== 'ready' && state.kind !== 'rendering' && (
                        <Button
                            type="button"
                            variant="secondary"
                            onClick={requestCaptions}
                            disabled={captionRequest.kind === 'sending'}
                            data-testid="share-video-add-captions"
                        >
                            <Captions className="h-4 w-4 mr-2" />
                            Add captions
                        </Button>
                    )}
                </div>
            )}

            {/* The live preview: frames are drawn here as they are encoded. */}
            <canvas
                ref={canvasRef}
                width={720}
                height={720}
                aria-hidden="true"
                style={{ aspectRatio: `${format.width} / ${format.height}` }}
                className={rendering ? 'block w-40 rounded-md bg-secondary' : 'hidden'}
            />

            {/* The result, playable here so the creator sees what they made
                without opening the downloaded file. */}
            {state.kind === 'done' && (
                <video
                    src={state.url}
                    controls
                    playsInline
                    onPlay={(e) => {
                        const video = e.currentTarget;
                        setAudioSessionType('playback');
                        videoPlaybackTokenRef.current = claimPlayback(() => {
                            if (!video.paused) video.pause();
                            videoPlaybackTokenRef.current = null;
                        });
                    }}
                    onPause={() => {
                        releasePlayback(videoPlaybackTokenRef.current);
                        videoPlaybackTokenRef.current = null;
                    }}
                    onEnded={() => {
                        releasePlayback(videoPlaybackTokenRef.current);
                        videoPlaybackTokenRef.current = null;
                    }}
                    aria-label="Preview of your share video"
                    style={{
                        aspectRatio: `${shareVideoFormat(state.format).width} / ${shareVideoFormat(state.format).height}`,
                    }}
                    className={`block rounded-md bg-secondary ${state.format === 'portrait' ? 'w-44' : 'w-full max-w-xs'}`}
                    data-testid="share-video-player"
                />
            )}

            {rendering && (
                <div className="space-y-2" data-testid="share-video-progress">
                    <Progress value={percent} className="h-2" aria-label="Video progress" />
                    <p className="text-xs text-muted-foreground">
                        {PHASE_LABEL[state.phase]} {percent}%
                    </p>
                </div>
            )}

            {blockedReason ? (
                <>
                    <Button type="button" variant="secondary" disabled data-testid="share-video-button">
                        <Film className="h-4 w-4 mr-2" />
                        Download share video
                    </Button>
                    <p className="text-sm text-muted-foreground" data-testid="share-video-blocked">
                        {blockedReason}
                    </p>
                    {transcribing && !baseBlockedReason && (
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={skipCaptionsAndStart}
                            disabled={support === null}
                            data-testid="share-video-skip-captions"
                        >
                            Make it without captions
                        </Button>
                    )}
                </>
            ) : rendering ? (
                <Button type="button" variant="secondary" onClick={stop} data-testid="share-video-stop">
                    <Square className="h-4 w-4 mr-2" />
                    Stop
                </Button>
            ) : state.kind === 'done' ? (
                <div className="flex flex-wrap gap-2">
                    {state.canShare && (
                        <Button type="button" onClick={() => share(state)} data-testid="share-video-share">
                            <Share2 className="h-4 w-4 mr-2" />
                            Share video
                        </Button>
                    )}
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => saveBlobUrl(state.url, state.filename)}
                        data-testid="share-video-save"
                    >
                        <Download className="h-4 w-4 mr-2" />
                        {state.canShare ? 'Save video' : 'Save again'}
                    </Button>
                    <Button type="button" variant="ghost" onClick={start} data-testid="share-video-again">
                        Make it again
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={copyAltText}
                        data-testid="share-video-copy-alt"
                    >
                        {altState === 'copied' ? (
                            <>
                                <Check className="h-4 w-4 mr-2" />
                                Copied
                            </>
                        ) : (
                            <>
                                <Copy className="h-4 w-4 mr-2" />
                                Copy alt text
                            </>
                        )}
                    </Button>
                    {hasCaptions && (
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => downloadCaptions(state.filename)}
                            data-testid="share-video-captions-file"
                        >
                            <FileText className="h-4 w-4 mr-2" />
                            Download captions (.vtt)
                        </Button>
                    )}
                </div>
            ) : (
                <Button
                    type="button"
                    variant="secondary"
                    onClick={start}
                    disabled={support === null}
                    data-testid="share-video-button"
                >
                    <Film className="h-4 w-4 mr-2" />
                    {state.kind === 'error' ? 'Try again' : 'Download share video'}
                </Button>
            )}

            <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {altState === 'copied'
                    ? 'Alt text copied.'
                    : altState === 'error'
                      ? 'Could not copy. Select the text and copy it manually.'
                      : captionRequest.kind === 'sending'
                        ? 'Asking for captions…'
                        : captionsPending && captionRequests > 0 && state.kind !== 'done'
                          ? 'Captions requested.'
                          : hasCaptions && captionRequests > 0 && state.kind !== 'done'
                            ? 'Captions are ready.'
                            : state.kind !== 'done'
                              ? ''
                              : (shareNote ??
                                (state.canShare ? 'Your video is ready.' : `Saved ${state.filename}.`))}
            </p>
            {captionRequest.kind === 'error' && (
                <p className="text-sm text-destructive" role="alert" data-testid="share-video-captions-error">
                    {captionRequest.message}
                </p>
            )}
            {state.kind === 'error' && (
                <p className="text-sm text-destructive" role="alert" data-testid="share-video-error">
                    {state.message}
                </p>
            )}

            <AtmospherePostSection
                prompt={prompt}
                renderedVideo={
                    state.kind === 'done'
                        ? { file: state.file, format: state.format }
                        : null
                }
            />
        </div>
    );
}
