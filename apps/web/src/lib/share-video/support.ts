import { SHARE_VIDEO } from './timeline';

/**
 * Can this browser make the share video?
 *
 * The Phase 1 spike proved WebCodecs H.264 + AAC on Android Chrome. Safari and
 * Firefox were not measured, so rather than guess by user agent we ask the
 * encoders themselves, with the exact configs `render.ts` will use. There is
 * deliberately no Opus fallback: Bluesky expects AAC, and a video it rejects
 * at upload is worse than an honest "not in this browser".
 */

export type ShareVideoUnsupportedReason =
    /** No WebCodecs at all (or no canvas-to-frame path). */
    | 'no-webcodecs'
    /** WebCodecs exists but will not encode H.264 at 720×720. */
    | 'no-h264'
    /** WebCodecs exists but will not encode AAC. */
    | 'no-aac';

export type ShareVideoSupport = { ok: true } | { ok: false; reason: ShareVideoUnsupportedReason };

interface ConfigProbe<C> {
    isConfigSupported(config: C): Promise<{ supported?: boolean }>;
}

/**
 * The slice of the WebCodecs globals the probe needs. Injected so the
 * branching is testable without a browser; `browserCodecs()` supplies the real
 * ones.
 */
export interface CodecEnvironment {
    VideoEncoder?: ConfigProbe<VideoEncoderConfig>;
    AudioEncoder?: ConfigProbe<AudioEncoderConfig>;
    hasVideoFrame: boolean;
    hasAudioData: boolean;
}

export function videoEncoderConfig(): VideoEncoderConfig {
    return {
        codec: SHARE_VIDEO.videoCodec,
        width: SHARE_VIDEO.width,
        height: SHARE_VIDEO.height,
        bitrate: SHARE_VIDEO.videoBitrate,
        framerate: SHARE_VIDEO.fps,
        // Emit Annex-B-free (avcC) output, which is what an mp4 muxer wants.
        avc: { format: 'avc' },
    };
}

export function audioEncoderConfig(): AudioEncoderConfig {
    return {
        codec: SHARE_VIDEO.audioCodec,
        sampleRate: SHARE_VIDEO.sampleRate,
        numberOfChannels: 1,
        bitrate: SHARE_VIDEO.audioBitrate,
    };
}

/** The real globals, read defensively — any of them may be missing. */
export function browserCodecs(): CodecEnvironment {
    return {
        VideoEncoder: typeof VideoEncoder === 'function' ? VideoEncoder : undefined,
        AudioEncoder: typeof AudioEncoder === 'function' ? AudioEncoder : undefined,
        hasVideoFrame: typeof VideoFrame === 'function',
        hasAudioData: typeof AudioData === 'function',
    };
}

/** `isConfigSupported` rejects (rather than resolving false) on some configs. */
async function probe<C>(api: ConfigProbe<C>, config: C): Promise<boolean> {
    try {
        return (await api.isConfigSupported(config)).supported === true;
    } catch {
        return false;
    }
}

export async function detectShareVideoSupport(
    env: CodecEnvironment = browserCodecs(),
): Promise<ShareVideoSupport> {
    if (!env.VideoEncoder || !env.AudioEncoder || !env.hasVideoFrame || !env.hasAudioData) {
        return { ok: false, reason: 'no-webcodecs' };
    }
    const [h264, aac] = await Promise.all([
        probe(env.VideoEncoder, videoEncoderConfig()),
        probe(env.AudioEncoder, audioEncoderConfig()),
    ]);
    if (!h264) return { ok: false, reason: 'no-h264' };
    if (!aac) return { ok: false, reason: 'no-aac' };
    return { ok: true };
}

/** One short sentence per reason, for the dialog. */
export function unsupportedMessage(reason: ShareVideoUnsupportedReason): string {
    switch (reason) {
        case 'no-webcodecs':
            return "This browser can't make videos. Try the latest Chrome or Edge.";
        case 'no-h264':
            return "This browser can't encode H.264 video, the format Bluesky needs. Try the latest Chrome or Edge.";
        case 'no-aac':
            return "This browser can't encode AAC audio, the format Bluesky needs. Try the latest Chrome or Edge.";
    }
}
