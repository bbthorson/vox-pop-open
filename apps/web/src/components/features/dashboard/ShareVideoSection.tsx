'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { Download, Film, Square } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Progress } from '@vox-pop/ui/components/ui/progress';
import type { AuthenticatedApi } from '@vox-pop/bff-client/authenticated-client';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptPrompt } from '@vox-pop/bff-client/bff-reads';
import {
    detectShareVideoSupport,
    unsupportedMessage,
    type ShareVideoSupport,
} from '@/lib/share-video/support';
import { classifyLength, endCardLink } from '@/lib/share-video/timeline';
import type { ShareVideoInput, ShareVideoPhase } from '@/lib/share-video/render';
import { promptPublicUrl } from '@/lib/prompt-share';

interface ShareVideoSectionProps {
    prompt: PromptView;
}

type RenderState =
    | { kind: 'idle' }
    | { kind: 'rendering'; phase: ShareVideoPhase; fraction: number }
    | { kind: 'done'; url: string; filename: string }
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
        waveformPeaks: prompt.record.waveformPeaks,
        segments: prompt.transcriptSegments,
        link: endCardLink(promptPublicUrl(prompt), handle),
    };
}

/** How often the dialog re-reads a prompt whose transcript is still being made. */
export const TRANSCRIPT_POLL_MS = 5_000;

/**
 * The prompt as the share video should see it. While Antiphony's transcribe
 * stage is `pending`, a video made now would have no captions — and muted
 * autoplay makes captions most of what a viewer gets — so the action waits.
 * Rather than make the creator close and reopen the dialog, this re-reads
 * `GET /prompts/{id}` every few seconds until the stage settles, then hands
 * back the fresher prompt (with its segments). A failed read just waits for
 * the next tick.
 */
export function usePromptAwaitingTranscript(
    prompt: PromptView,
    authenticatedApi: { getData: (path: string) => Promise<unknown> },
): PromptView {
    const [fresh, setFresh] = useState<PromptView | null>(null);
    const current = fresh?.record.id === prompt.record.id ? fresh : prompt;
    const pending = current.transcriptStatus === 'pending';
    const promptId = prompt.record.id;

    useEffect(() => {
        if (!pending) return;
        let live = true;
        const timer = setInterval(async () => {
            try {
                const next = adaptPrompt(
                    await authenticatedApi.getData(`/prompts/${encodeURIComponent(promptId)}`),
                );
                if (live && next) setFresh(next);
            } catch {
                // Try again on the next tick.
            }
        }, TRANSCRIPT_POLL_MS);
        return () => {
            live = false;
            clearInterval(timer);
        };
    }, [pending, promptId, authenticatedApi]);

    return current;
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
    const prompt = usePromptAwaitingTranscript(openedWith, authenticatedApi);
    const [support, setSupport] = useState<ShareVideoSupport | null>(null);
    const [state, setState] = useState<RenderState>({ kind: 'idle' });
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    const objectUrlRef = useRef<string | null>(null);

    useEffect(() => {
        let live = true;
        detectShareVideoSupport().then((s) => {
            if (live) setSupport(s);
        });
        return () => {
            live = false;
        };
    }, []);

    // Closing the dialog unmounts this section: stop any render in flight and
    // release the finished file.
    useEffect(
        () => () => {
            abortRef.current?.abort();
            if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        },
        [],
    );

    const length = classifyLength(prompt.durationMs);
    const hasAudio = Boolean(prompt.record.audioUrl);
    const hasCaptions = (prompt.transcriptSegments?.length ?? 0) > 0;
    const transcribing = prompt.transcriptStatus === 'pending';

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
        setState({ kind: 'rendering', phase: 'preparing', fraction: 0 });

        try {
            const { renderShareVideo, shareVideoFilename } = await import('@/lib/share-video/render');
            const input = shareVideoInput(prompt, authenticatedApi);
            const blob = await renderShareVideo(input, {
                canvas,
                signal: controller.signal,
                onProgress: ({ phase, fraction }) => {
                    if (!controller.signal.aborted) setState({ kind: 'rendering', phase, fraction });
                },
            });
            if (controller.signal.aborted) return;
            const url = URL.createObjectURL(blob);
            objectUrlRef.current = url;
            const filename = shareVideoFilename(input.handle, input.title);
            setState({ kind: 'done', url, filename });
            saveBlobUrl(url, filename);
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
    }, [prompt, authenticatedApi]);

    const stop = () => abortRef.current?.abort();

    // Why the action is unavailable, if it is. Explained rather than hidden, so
    // a creator on an unsupported browser learns where it will work. Facts
    // about the prompt come first: switching browsers would not fix those.
    const blockedReason: string | null = !hasAudio
        ? "This prompt's audio isn't ready yet."
        : length.kind === 'too-long'
          ? 'This prompt is too long for a social video. Prompts recorded today are capped at 90 seconds.'
          : support && !support.ok
            ? unsupportedMessage(support.reason)
            : transcribing
              ? 'The captions are still being made from the transcript. This unlocks by itself, usually within a minute.'
              : null;

    const rendering = state.kind === 'rendering';
    const percent = rendering ? Math.round(state.fraction * 100) : 0;

    return (
        <div className="space-y-2" data-testid="share-video-section">
            <p className="text-sm font-medium leading-none">Video for social posts</p>
            <p className="text-sm text-muted-foreground">
                A square video of this prompt with captions, made in your browser. Post it
                to Bluesky yourself and put the link in the post.
            </p>

            {length.kind === 'long' && !blockedReason && (
                <p className="text-sm text-muted-foreground" data-testid="share-video-long">
                    This prompt runs longer than 90 seconds, so the video may be longer than
                    some networks accept. Check before you post.
                </p>
            )}
            {!hasCaptions && !blockedReason && (
                <p className="text-sm text-muted-foreground" data-testid="share-video-no-captions">
                    {prompt.transcriptStatus === 'failed'
                        ? "This prompt's transcript couldn't be made, so the video will have no captions."
                        : 'This prompt has no transcript, so the video will have no captions.'}
                </p>
            )}

            {/* The live preview: frames are drawn here as they are encoded. */}
            <canvas
                ref={canvasRef}
                width={720}
                height={720}
                aria-hidden="true"
                className={
                    rendering || state.kind === 'done'
                        ? 'block w-40 h-40 rounded-md bg-secondary'
                        : 'hidden'
                }
            />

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
                </>
            ) : rendering ? (
                <Button type="button" variant="secondary" onClick={stop} data-testid="share-video-stop">
                    <Square className="h-4 w-4 mr-2" />
                    Stop
                </Button>
            ) : state.kind === 'done' ? (
                <div className="flex flex-wrap gap-2">
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => saveBlobUrl(state.url, state.filename)}
                    >
                        <Download className="h-4 w-4 mr-2" />
                        Save again
                    </Button>
                    <Button type="button" variant="ghost" onClick={start}>
                        Make it again
                    </Button>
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
                {state.kind === 'done' ? `Saved ${state.filename}.` : ''}
            </p>
            {state.kind === 'error' && (
                <p className="text-sm text-destructive" role="alert" data-testid="share-video-error">
                    {state.message}
                </p>
            )}
        </div>
    );
}
