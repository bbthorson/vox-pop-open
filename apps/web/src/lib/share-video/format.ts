import { SHARE_VIDEO } from './timeline';

/**
 * The frame shapes the share video can be rendered in.
 *
 * One composition, laid out per format by `layout.ts`: square for feeds
 * (Bluesky, Instagram and LinkedIn posts), 9:16 portrait for the full-screen
 * vertical surfaces (Reels, TikTok, Shorts, Stories). Both are 720 px wide, so
 * type sizes mean the same thing in either and the portrait frame simply has
 * more height to spend.
 *
 * Pure and DOM-free. `SHARE_FORMATS` is what a format picker lists.
 */

export type ShareVideoFormatId = 'square' | 'portrait';

export interface ShareVideoFormat {
    id: ShareVideoFormatId;
    /** Short name for a picker. */
    label: string;
    /** `1:1`, `9:16`. */
    aspect: string;
    /** Where it fits, for a picker's hint line. */
    hint: string;
    width: number;
    height: number;
    /**
     * H.264 bitrate. Portrait has 1.78× the pixels, so it gets more bits.
     *
     * Sized so the file stays under Bluesky web's 25 MB re-encode threshold
     * (it re-encodes at 3 Mbps at or above that, softening burned-in
     * captions). Worst case is a prompt at PROMPT_MAX_DURATION_MS (90 s) plus
     * the 3.5 s end card = 93.5 s, with 96 kbps AAC:
     *   square   (1.5 + 0.096) Mbps × 93.5 s / 8 = 18.7 MB
     *   portrait (1.8 + 0.096) Mbps × 93.5 s / 8 = 22.2 MB
     * Ceiling for video alone at ~24 MB: 24e6 × 8 / 93.5 − 96 kbps ≈ 1.96 Mbps,
     * so portrait keeps ~8% headroom for mp4 container overhead. The frame is
     * flat colour and crisp shapes, which compresses well at these rates.
     */
    videoBitrate: number;
}

export const DEFAULT_SHARE_VIDEO_FORMAT: ShareVideoFormatId = 'square';

export const SHARE_FORMATS: readonly ShareVideoFormat[] = [
    {
        id: 'square',
        label: 'Square',
        aspect: '1:1',
        hint: 'Feed posts: Bluesky, Instagram, LinkedIn',
        width: SHARE_VIDEO.width,
        height: SHARE_VIDEO.height,
        videoBitrate: SHARE_VIDEO.videoBitrate,
    },
    {
        id: 'portrait',
        label: 'Vertical',
        aspect: '9:16',
        hint: 'Reels, TikTok, Shorts, Stories',
        width: 720,
        height: 1280,
        videoBitrate: 1_800_000,
    },
];

/** The format for an id; the default (square) when none is given. */
export function shareVideoFormat(id: ShareVideoFormatId = DEFAULT_SHARE_VIDEO_FORMAT): ShareVideoFormat {
    return SHARE_FORMATS.find((f) => f.id === id) ?? SHARE_FORMATS[0];
}

// ---------------------------------------------------------------------------
// H.264 level
// ---------------------------------------------------------------------------

/**
 * H.264 level limits (ITU-T H.264 Table A-1) for the levels a phone-friendly
 * Baseline stream would use. `maxFs` is macroblocks per frame, `maxMbps`
 * macroblocks per second, `maxKbps` the Baseline bitrate ceiling.
 */
const H264_LEVELS = [
    { idc: 0x1f, name: '3.1', maxFs: 3600, maxMbps: 108_000, maxKbps: 14_000 },
    { idc: 0x20, name: '3.2', maxFs: 5120, maxMbps: 216_000, maxKbps: 20_000 },
    { idc: 0x28, name: '4.0', maxFs: 8192, maxMbps: 245_760, maxKbps: 20_000 },
] as const;

/**
 * The lowest H.264 level that carries this frame size, rate and bitrate.
 *
 * Lowest, because a lower level is decodable by more devices. Both formats
 * land on 3.1 — square uses 2,025 MB/frame, and 720×1280 is 45×80 = 3,600
 * MB/frame and 108,000 MB/s at 30 fps, exactly level 3.1's ceilings (the
 * limits are inclusive). The table exists so a future 1080p format picks 4.0
 * by arithmetic rather than by someone remembering to.
 */
export function h264Level(
    width: number,
    height: number,
    fps: number,
    bitrate: number,
): (typeof H264_LEVELS)[number] {
    const mbW = Math.ceil(width / 16);
    const mbH = Math.ceil(height / 16);
    const fs = mbW * mbH;
    for (const level of H264_LEVELS) {
        // Also Annex A's aspect bound: neither side may exceed sqrt(8 × MaxFS).
        const side = Math.sqrt(8 * level.maxFs);
        if (
            fs <= level.maxFs &&
            fs * fps <= level.maxMbps &&
            bitrate <= level.maxKbps * 1000 &&
            mbW <= side &&
            mbH <= side
        ) {
            return level;
        }
    }
    return H264_LEVELS[H264_LEVELS.length - 1];
}

/**
 * The `avc1` codec string for a format: Baseline profile (`42`, no constraint
 * flags — the spike's `avc1.42001f`), at the level the format needs.
 */
export function h264CodecFor(format: ShareVideoFormat, fps: number = SHARE_VIDEO.fps): string {
    const level = h264Level(format.width, format.height, fps, format.videoBitrate);
    return `avc1.4200${level.idc.toString(16).padStart(2, '0')}`;
}
