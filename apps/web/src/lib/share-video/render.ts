import { FONT_ARVO_VAR, FONT_RUBIK_VAR } from '@vox-pop/design-tokens/fonts';
import { ApiError } from '@vox-pop/bff-client/client';
import type { TranscriptSegment } from 'shared/types/audio';
import {
    drawShareVideoFrame,
    layoutCaptions,
    shareVideoFontFaces,
    type ShareVideoFonts,
    type ShareVideoFrameMeta,
} from './draw';
import { DEFAULT_SHARE_VIDEO_FORMAT, shareVideoFormat, type ShareVideoFormatId } from './format';
import { formatMetrics } from './layout';
import { audioEncoderConfig, videoEncoderConfig } from './support';
import {
    SHARE_VIDEO,
    amplitudeFromSamples,
    amplitudeFromWaveform,
    classifyLength,
    waveformBars,
} from './timeline';

/**
 * Renders a prompt as an audiogram mp4, entirely in this tab.
 *
 * Canvas frames → WebCodecs `VideoEncoder` (H.264) + `AudioEncoder` (AAC) →
 * Mediabunny's mp4 muxer, fast-start, in memory. This is the Phase 1 spike's
 * pipeline (`specs/future/social-video-revival.md` § 7) moved into the app:
 * same encoder configs, same audio-first ordering, same encoder backpressure.
 * The prompt's audio comes in through the BFF; nothing goes out and nothing is
 * persisted — the result is a Blob the creator downloads and posts by hand.
 *
 * Callers must have run `detectShareVideoSupport()` first; this module assumes
 * the codecs exist.
 */

export interface ShareVideoInput {
    /**
     * Fetches the prompt's audio bytes. The dashboard binds this to the BFF's
     * `GET /prompts/{id}/audio` through the authenticated client
     * (`shareVideoInput` in `ShareVideoSection.tsx`); this module stays out of
     * transport and auth.
     */
    fetchAudio: (signal: AbortSignal) => Promise<ArrayBuffer>;
    /** Without the leading `@`. */
    handle: string;
    title: string;
    avatarUrl: string | null;
    /**
     * Fetches the creator's avatar bytes from the BFF's `GET /users/me/avatar`,
     * which is same-CORS as `fetchAudio`. The avatar hosts send no CORS headers,
     * so without this the direct load below fails and the dot shows the
     * speaking glyph instead of the creator's face. Optional: absent, only the
     * direct load is tried.
     */
    fetchAvatar?: (signal: AbortSignal) => Promise<Blob>;
    /** Antiphony's 0–1 waveform peaks, when it has produced them. */
    waveformPeaks: readonly number[] | undefined;
    /** Antiphony's time-coded transcript, when it has produced one. */
    segments: readonly TranscriptSegment[] | undefined;
    /** End-card link line. */
    link: string;
}

export type ShareVideoPhase = 'preparing' | 'audio' | 'video' | 'finishing';

interface ShareVideoProgress {
    phase: ShareVideoPhase;
    /** 0–1 across the whole render. */
    fraction: number;
}

type ShareVideoErrorCode =
    | 'audio-fetch'
    | 'audio-decode'
    | 'too-long'
    | 'encode'
    | 'cancelled';

/** A failure the dialog can explain in one sentence. */
class ShareVideoError extends Error {
    constructor(
        readonly code: ShareVideoErrorCode,
        message: string,
        options?: { cause?: unknown },
    ) {
        super(message, options);
        this.name = 'ShareVideoError';
    }
}

interface RenderOptions {
    /** Frames are drawn here; the dialog shows it as a live preview. */
    canvas: HTMLCanvasElement;
    signal: AbortSignal;
    onProgress?: (p: ShareVideoProgress) => void;
    /**
     * Frame shape (`SHARE_FORMATS`); square when omitted. The canvas is resized
     * to it, so a preview element should take its aspect ratio from the format.
     */
    format?: ShareVideoFormatId;
}

const CANCELLED = () => new ShareVideoError('cancelled', 'Stopped.');

function throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) throw CANCELLED();
}

/** Yield to the event loop so the dialog can repaint and the Stop button works. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Encoder backpressure, ported from the spike: once more than 8 frames are
 * queued, wait until the encoder has drained to 4. Without it a fast canvas
 * outruns a slow hardware encoder and memory climbs with every queued frame.
 */
function drainEncoder(encoder: { encodeQueueSize: number }): Promise<void> {
    if (encoder.encodeQueueSize <= 8) return Promise.resolve();
    return new Promise((resolve) => {
        const tick = () => (encoder.encodeQueueSize <= 4 ? resolve() : setTimeout(tick, 1));
        tick();
    });
}

/**
 * `next/font` self-hosts Arvo and Rubik under hashed family names and exposes
 * them as CSS variables; canvas needs the literal family list.
 */
function resolveFonts(): ShareVideoFonts {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) => {
        const v = style.getPropertyValue(name).trim();
        return v ? `${v}, ${fallback}` : fallback;
    };
    return {
        heading: read(FONT_ARVO_VAR, 'Arvo, serif'),
        body: read(FONT_RUBIK_VAR, 'Rubik, sans-serif'),
    };
}

/**
 * Make sure every face the frame uses is loaded before the first draw — a
 * canvas draws with whatever is ready, so an unloaded font would be baked into
 * the video as the fallback serif.
 */
async function loadFonts(fonts: ShareVideoFonts): Promise<void> {
    if (typeof document === 'undefined' || !document.fonts) return;
    try {
        await Promise.all(shareVideoFontFaces(fonts).map((face) => document.fonts.load(face)));
        await document.fonts.ready;
    } catch {
        // A font that will not load is a cosmetic loss, not a failed render.
    }
}

/** A decoded avatar and its pixel size, for the square crop in `drawFace`. */
interface LoadedAvatar {
    image: CanvasImageSource;
    width: number;
    height: number;
}

/**
 * The creator's avatar, or null (the dot then shows the speaking glyph).
 *
 * Whatever is drawn must not taint the canvas — a tainted canvas makes
 * `new VideoFrame(canvas)` throw. So it is read either as bytes from the BFF
 * (`fetchAvatar`, the path that works: the avatar hosts send no CORS headers)
 * or, failing that, as an image requested with CORS from its own URL, which
 * works only on a host that does send them. Neither failing is an error: the
 * video is still worth making without a face.
 */
async function loadAvatar(input: ShareVideoInput, signal: AbortSignal): Promise<LoadedAvatar | null> {
    const url = input.avatarUrl;
    if (!url) return null;
    if (input.fetchAvatar && typeof createImageBitmap === 'function') {
        try {
            const blob = await input.fetchAvatar(signal);
            const bitmap = await createImageBitmap(blob);
            if (bitmap.width > 0 && bitmap.height > 0) {
                return { image: bitmap, width: bitmap.width, height: bitmap.height };
            }
        } catch {
            // Fall through to the direct load.
        }
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.src = url;
    try {
        await img.decode();
        return img.naturalWidth > 0 ? { image: img, width: img.naturalWidth, height: img.naturalHeight } : null;
    } catch {
        return null;
    }
}

/**
 * One sentence for a failed audio fetch, by what the BFF said. The route is
 * author-only and names no URL, so the failures are few: the session, the
 * prompt, the limit, or Antiphony behind it.
 */
function audioFetchMessage(err: unknown): string {
    if (err instanceof ApiError) {
        if (err.status === 401) return 'Your session has expired. Sign in again, then try again.';
        if (err.status === 403) return "Only this prompt's author can make a video of it.";
        if (err.status === 404) return "This prompt's audio couldn't be found.";
        if (err.status === 429) return 'Too many tries in a row. Wait a minute, then try again.';
    }
    return "Couldn't load this prompt's audio. Try again in a moment.";
}

/**
 * Fetch and decode the prompt audio, resampled to 48 kHz mono.
 *
 * The bytes come from the BFF, which fetches them from Antiphony for the
 * prompt's author — the browser never talks to Antiphony's audio route, which
 * serves playback but deliberately not reads from another origin.
 */
async function loadAudio(
    fetchAudio: ShareVideoInput['fetchAudio'],
    signal: AbortSignal,
): Promise<{ samples: Float32Array; seconds: number }> {
    let bytes: ArrayBuffer;
    try {
        bytes = await fetchAudio(signal);
    } catch (err) {
        if (signal.aborted) throw CANCELLED();
        throw new ShareVideoError('audio-fetch', audioFetchMessage(err), { cause: err });
    }
    throwIfAborted(signal);

    const sr = SHARE_VIDEO.sampleRate;
    try {
        const decoded = await new OfflineAudioContext(1, 1, sr).decodeAudioData(bytes);
        // Render through a mono, 48 kHz offline graph: that both resamples and
        // down-mixes, whatever the upload's own rate and channel count.
        const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * sr)), sr);
        const source = offline.createBufferSource();
        source.buffer = decoded;
        source.connect(offline.destination);
        source.start();
        const rendered = await offline.startRendering();
        return { samples: rendered.getChannelData(0), seconds: decoded.duration };
    } catch (err) {
        throw new ShareVideoError('audio-decode', "This browser couldn't read the prompt's audio.", {
            cause: err,
        });
    }
}

/**
 * Download name: `voxpop-<handle>-<title words>.mp4`, filesystem-safe. A
 * non-default format is named in it (`…-vertical.mp4`), so a creator who
 * downloads both can tell them apart; square keeps the plain name.
 */
export function shareVideoFilename(handle: string, title: string, format?: ShareVideoFormatId): string {
    const slug = (s: string) =>
        s
            .normalize('NFKD')
            .replace(/[^\w\s-]/g, '')
            .trim()
            .toLowerCase()
            .replace(/[\s_-]+/g, '-')
            .slice(0, 40)
            .replace(/-+$/, '');
    const suffix = format && format !== DEFAULT_SHARE_VIDEO_FORMAT ? slug(shareVideoFormat(format).label) : '';
    const parts = ['voxpop', slug(handle.replace(/^@/, '')), slug(title), suffix].filter(Boolean);
    return `${parts.join('-')}.mp4`;
}

export async function renderShareVideo(
    input: ShareVideoInput,
    { canvas, signal, onProgress, format: formatId }: RenderOptions,
): Promise<Blob> {
    const { fps, outroSeconds, sampleRate, keyframeIntervalSeconds } = SHARE_VIDEO;
    const format = shareVideoFormat(formatId);
    const { width, height } = format;
    const report = (phase: ShareVideoPhase, fraction: number) =>
        onProgress?.({ phase, fraction: Math.max(0, Math.min(1, fraction)) });

    report('preparing', 0);
    const fonts = resolveFonts();
    // The muxer is loaded here, on the first render, never with the dialog.
    const [mb, audio, avatar] = await Promise.all([
        import('mediabunny'),
        loadAudio(input.fetchAudio, signal),
        loadAvatar(input, signal),
        loadFonts(fonts),
    ]);
    throwIfAborted(signal);

    if (classifyLength(audio.seconds * 1000).kind === 'too-long') {
        throw new ShareVideoError(
            'too-long',
            'This prompt is too long for a social video. Prompts recorded today are capped at 90 seconds.',
        );
    }

    const amps =
        input.waveformPeaks && input.waveformPeaks.length > 0
            ? amplitudeFromWaveform(input.waveformPeaks, audio.seconds, fps)
            : amplitudeFromSamples(audio.samples, sampleRate, fps);

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new ShareVideoError('encode', "This browser couldn't draw the video frames.");
    canvas.width = width;
    canvas.height = height;

    const meta: ShareVideoFrameMeta = {
        handle: input.handle.replace(/^@/, ''),
        title: input.title,
        avatar: avatar?.image ?? null,
        avatarSize: avatar ? { width: avatar.width, height: avatar.height } : null,
        segments: layoutCaptions(ctx, input.segments ?? [], fonts, format.id),
        link: input.link,
        fonts,
        format: format.id,
        waveform: waveformBars(amps, formatMetrics(format).waveformBars),
    };

    // --- Muxer -------------------------------------------------------------
    const target = new mb.BufferTarget();
    const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target,
    });
    const videoSource = new mb.EncodedVideoPacketSource('avc');
    const audioSource = new mb.EncodedAudioPacketSource('aac');
    output.addVideoTrack(videoSource, { frameRate: fps });
    output.addAudioTrack(audioSource);
    await output.start();

    // Encoder output callbacks are synchronous; the muxer's `add` is async and
    // must see packets in decode order, so each track gets one promise chain.
    let failure: unknown = null;
    let audioChain: Promise<void> = Promise.resolve();
    let videoChain: Promise<void> = Promise.resolve();
    const fail = (e: unknown) => {
        failure ??= e;
    };

    const audioEncoder = new AudioEncoder({
        output: (chunk, chunkMeta) => {
            const packet = mb.EncodedPacket.fromEncodedChunk(chunk);
            audioChain = audioChain.then(() => audioSource.add(packet, chunkMeta)).catch(fail);
        },
        error: fail,
    });
    const videoEncoder = new VideoEncoder({
        output: (chunk, chunkMeta) => {
            const packet = mb.EncodedPacket.fromEncodedChunk(chunk);
            videoChain = videoChain.then(() => videoSource.add(packet, chunkMeta)).catch(fail);
        },
        error: fail,
    });

    const cleanup = async () => {
        for (const enc of [audioEncoder, videoEncoder]) {
            if (enc.state !== 'closed') {
                try {
                    enc.close();
                } catch {
                    /* already closing */
                }
            }
        }
        if (output.state !== 'finalized' && output.state !== 'canceled') {
            await output.cancel().catch(() => undefined);
        }
    };

    const throwIfFailed = () => {
        if (failure) {
            throw new ShareVideoError('encode', 'The video encoder stopped with an error.', {
                cause: failure,
            });
        }
    };

    try {
        // --- Audio (fast; ~5% of the job) ------------------------------------
        report('audio', 0.02);
        audioEncoder.configure(audioEncoderConfig());
        const CHUNK = 1024;
        for (let off = 0; off < audio.samples.length; off += CHUNK) {
            throwIfAborted(signal);
            throwIfFailed();
            const slice = audio.samples.slice(off, Math.min(off + CHUNK, audio.samples.length));
            const data = new AudioData({
                format: 'f32-planar',
                sampleRate,
                numberOfFrames: slice.length,
                numberOfChannels: 1,
                timestamp: Math.round((off / sampleRate) * 1e6),
                data: slice,
            });
            audioEncoder.encode(data);
            data.close();
            await drainEncoder(audioEncoder);
        }
        await audioEncoder.flush();
        audioEncoder.close();
        throwIfFailed();

        // --- Video -----------------------------------------------------------
        videoEncoder.configure(videoEncoderConfig(format.id));
        const totalSeconds = audio.seconds + outroSeconds;
        const frames = Math.ceil(totalSeconds * fps);
        const keyEvery = fps * keyframeIntervalSeconds;
        const frameDurationUs = Math.round(1e6 / fps);
        for (let f = 0; f < frames; f++) {
            throwIfAborted(signal);
            throwIfFailed();
            const t = f / fps;
            drawShareVideoFrame(ctx, t, audio.seconds, f < amps.length ? amps[f] : 0, meta);
            const frame = new VideoFrame(canvas, {
                timestamp: Math.round(t * 1e6),
                duration: frameDurationUs,
            });
            videoEncoder.encode(frame, { keyFrame: f % keyEvery === 0 });
            frame.close();
            if (f % 15 === 0) report('video', 0.05 + 0.9 * (f / frames));
            await drainEncoder(videoEncoder);
            if (f % 30 === 0) await nextTask();
        }
        await videoEncoder.flush();
        videoEncoder.close();
        throwIfFailed();

        // --- Mux -------------------------------------------------------------
        report('finishing', 0.96);
        await Promise.all([audioChain, videoChain]);
        throwIfFailed();
        throwIfAborted(signal);
        await output.finalize();
        if (!target.buffer) throw new ShareVideoError('encode', 'The video came out empty.');
        report('finishing', 1);
        return new Blob([target.buffer], { type: 'video/mp4' });
    } catch (err) {
        await cleanup();
        if (err instanceof ShareVideoError) throw err;
        if (signal.aborted) throw CANCELLED();
        throw new ShareVideoError('encode', 'The video encoder stopped with an error.', { cause: err });
    }
}
