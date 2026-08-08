import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { resolveStorageLocation } from "../utils/storage";

// =============================================================================
// Types
// =============================================================================

export type AspectRatio = "9:16" | "1:1" | "16:9";

interface VideoGenerationOptions {
    /** Firebase Storage download URL */
    audioUrl?: string;
    /** Direct GCS storage path (e.g. prompts/userId/uuid.webm) */
    storagePath?: string;
    /** Prompt title or text to overlay */
    title: string;
    /** Creator's handle (e.g. "brad") */
    handle: string;
    /** Target aspect ratio — defaults to 9:16 (vertical, Stories/Reels) */
    aspectRatio?: AspectRatio;
}

interface VideoGenerationResult {
    /** Public download URL for the generated video */
    videoUrl: string;
    /** GCS path for the generated video */
    storagePath: string;
}

// =============================================================================
// Dimensions per aspect ratio
// =============================================================================

const DIMENSIONS: Record<AspectRatio, { width: number; height: number }> = {
    "9:16": { width: 1080, height: 1920 },
    "1:1": { width: 1080, height: 1080 },
    "16:9": { width: 1920, height: 1080 },
};

// Brand colors — hex conversions from globals.css HSL values.
// Keep in sync with packages/ui/src/config/brand.ts (canonical reference).
// FFmpeg uses 0x prefix format instead of # prefix.
const BRAND = {
    /** Primary coral, light register — hsl(12 86% 44%) = #d13610. Fills only. */
    primaryHex: "0xD13610",
    /** Dark background — hsl(24 14% 7%) = #14110f */
    bgHex: "0x14110F",
    /** Light text */
    textLight: "0xFFFFFF",
    /** Muted text */
    textMuted: "0x999999",
    /**
     * CTA text — the DARK-register coral (hsl(14 88% 62%) = #f37149), because
     * this is coral drawn as text on `bgHex`. The light-register coral there
     * measures 3.79 and fails AA; this measures 6.49. Mirrors
     * BRAND_COLORS.primaryOnDark.
     */
    textCta: "0xF37149",
    /** Domain for video CTA overlay */
    domain: process.env.APP_DOMAIN || "voxpop.audio",
};

// Bundled font paths (deployed with the Cloud Function)
const FONTS = {
    heading: path.resolve(__dirname, "../../assets/fonts/Arvo-Bold.ttf"),
    body: path.resolve(__dirname, "../../assets/fonts/Rubik.ttf"),
};

// =============================================================================
// Main export
// =============================================================================

/**
 * Generate a branded waveform video from an audio file in Cloud Storage.
 *
 * Uses FFmpeg's `showwaves` filter to create the waveform visualization,
 * composited with text overlays for branding.
 *
 * The generated MP4 is uploaded to Cloud Storage and made publicly accessible.
 */
export async function generateWaveformVideo(
    options: VideoGenerationOptions,
): Promise<VideoGenerationResult> {
    const { title, handle, aspectRatio = "9:16" } = options;
    const dims = DIMENSIONS[aspectRatio];
    const ratioSlug = aspectRatio.replace(":", "x"); // "9x16"

    const location = resolveStorageLocation(options.audioUrl, options.storagePath);
    if (!location) {
        throw new Error("Could not resolve audio storage location");
    }

    const tmpId = randomUUID();
    const tmpAudio = path.join(os.tmpdir(), `${tmpId}.audio`);
    const tmpOutput = path.join(os.tmpdir(), `${tmpId}.mp4`);

    try {
        // 1. Download audio from GCS
        logger.log("[videoService] Downloading audio from GCS", {
            bucket: location.bucket,
            path: location.path,
        });
        await admin
            .storage()
            .bucket(location.bucket)
            .file(location.path)
            .download({ destination: tmpAudio });

        // 2. Probe audio duration (needed for the background color source)
        const duration = await probeAudioDuration(tmpAudio);
        logger.log("[videoService] Audio duration", { duration });

        // 3. Render — branded first, waveform-only if the text overlays fail
        await renderWithTextFallback({
            inputPath: tmpAudio,
            outputPath: tmpOutput,
            width: dims.width,
            height: dims.height,
            duration,
            title: truncateTitle(title, 40),
            handle,
        });

        // 4. Verify output exists
        if (!fs.existsSync(tmpOutput)) {
            throw new Error("FFmpeg completed but output file is missing");
        }
        const stats = fs.statSync(tmpOutput);
        logger.log("[videoService] Video generated", {
            sizeBytes: stats.size,
        });

        // 5. Upload to Cloud Storage
        const destPath = `videos/${location.path.split("/")[0]}/${tmpId}/${ratioSlug}.mp4`;
        const bucket = admin.storage().bucket();
        await bucket.upload(tmpOutput, {
            destination: destPath,
            metadata: {
                contentType: "video/mp4",
                cacheControl: "public, max-age=31536000",
                metadata: {
                    sourceAudio: location.path,
                    aspectRatio,
                    generatedAt: new Date().toISOString(),
                },
            },
        });

        // Make publicly accessible
        await bucket.file(destPath).makePublic();

        const videoUrl = `https://storage.googleapis.com/${bucket.name}/${destPath}`;
        logger.log("[videoService] Upload complete", { videoUrl, destPath });

        return { videoUrl, storagePath: destPath };
    } finally {
        // Clean up temp files
        for (const f of [tmpAudio, tmpOutput]) {
            try {
                if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch {
                // best-effort cleanup
            }
        }
    }
}

// =============================================================================
// FFmpeg helpers
// =============================================================================

interface FfmpegBuildOptions {
    inputPath: string;
    outputPath: string;
    width: number;
    height: number;
    duration: number;
    title: string;
    handle: string;
}

/**
 * Build the FFmpeg argument array.
 *
 * Strategy: Use `showwaves` for the waveform, `color` for the background,
 * and `drawtext` for branding overlays. If drawtext is unavailable (no
 * libfreetype), the function falls back to waveform-only without text.
 *
 * Filter graph layout (9:16 as example):
 *   - Dark background (full frame)
 *   - Waveform centered vertically
 *   - Title, handle, and CTA text overlays
 */
function buildFfmpegArgs(opts: FfmpegBuildOptions): string[] {
    const { inputPath, outputPath, width, height, duration, title, handle } = opts;

    // Waveform dimensions — spans full width, ~25% of height
    const waveH = Math.round(height * 0.25);
    const waveY = Math.round((height - waveH) / 2); // vertically centered

    // Text positions (relative to frame)
    const titleY = Math.round(height * 0.22);
    const handleY = titleY + 50;
    const ctaY = Math.round(height * 0.85);

    // Escape special characters for FFmpeg drawtext
    const safeTitle = escapeDrawtext(title);
    const safeHandle = escapeDrawtext(`@${handle}`);
    const safeCta = escapeDrawtext(`Listen at ${BRAND.domain}`);

    // Build the complex filter graph
    const filterComplex = [
        // Background
        `color=c=${BRAND.bgHex}:s=${width}x${height}:d=${duration}:r=30 [bg]`,
        // Waveform from audio
        `[0:a] showwaves=s=${width}x${waveH}:mode=cline:rate=30:colors=${BRAND.primaryHex}:scale=sqrt [waves]`,
        // Composite waveform onto background
        `[bg][waves] overlay=0:${waveY} [comp]`,
        // Text overlays (using bundled brand fonts)
        `[comp] drawtext=text='${safeTitle}':fontsize=48:fontcolor=${BRAND.textLight}:x=(w-tw)/2:y=${titleY}:fontfile='${FONTS.heading}',` +
        `drawtext=text='${safeHandle}':fontsize=32:fontcolor=${BRAND.textCta}:x=(w-tw)/2:y=${handleY}:fontfile='${FONTS.body}',` +
        `drawtext=text='${safeCta}':fontsize=24:fontcolor=${BRAND.textMuted}:x=(w-tw)/2:y=${ctaY}:fontfile='${FONTS.body}' [out]`,
    ].join("; ");

    return [
        "-i", inputPath,
        "-filter_complex", filterComplex,
        "-map", "[out]",
        "-map", "0:a",
        // Video codec
        "-c:v", "libx264",
        "-profile:v", "baseline",
        "-pix_fmt", "yuv420p",
        "-crf", "23",
        // Audio codec
        "-c:a", "aac",
        "-b:a", "128k",
        // Fast start for streaming
        "-movflags", "+faststart",
        // Overwrite output
        "-y",
        outputPath,
    ];
}

/**
 * Fallback FFmpeg args without drawtext (in case libfreetype is unavailable).
 * Generates waveform-only video without text overlays.
 */
export function buildFfmpegArgsFallback(opts: FfmpegBuildOptions): string[] {
    const { inputPath, outputPath, width, height, duration } = opts;

    const waveH = Math.round(height * 0.25);
    const waveY = Math.round((height - waveH) / 2);

    const filterComplex = [
        `color=c=${BRAND.bgHex}:s=${width}x${height}:d=${duration}:r=30 [bg]`,
        `[0:a] showwaves=s=${width}x${waveH}:mode=cline:rate=30:colors=${BRAND.primaryHex}:scale=sqrt [waves]`,
        `[bg][waves] overlay=0:${waveY} [out]`,
    ].join("; ");

    return [
        "-i", inputPath,
        "-filter_complex", filterComplex,
        "-map", "[out]",
        "-map", "0:a",
        "-c:v", "libx264",
        "-profile:v", "baseline",
        "-pix_fmt", "yuv420p",
        "-crf", "23",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "-y",
        outputPath,
    ];
}

/**
 * Escape text for FFmpeg drawtext filter.
 * Must escape: single quotes, colons, backslashes, semicolons.
 */
function escapeDrawtext(text: string): string {
    return text
        .replace(/\\/g, "\\\\\\\\")
        .replace(/'/g, "'\\\\\\''")
        .replace(/:/g, "\\\\:")
        .replace(/;/g, "\\\\;");
}

/**
 * Truncate a title to fit comfortably on screen.
 */
function truncateTitle(title: string, maxLen: number): string {
    if (title.length <= maxLen) return title;
    return title.slice(0, maxLen - 1) + "…";
}

/**
 * Probe the duration of an audio file using ffprobe.
 */
function probeAudioDuration(inputPath: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const proc = spawn("ffprobe", [
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "csv=p=0",
            inputPath,
        ]);

        let stdout = "";
        let stderr = "";

        proc.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });

        proc.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`ffprobe exited with code ${code}: ${stderr}`));
                return;
            }
            const duration = parseFloat(stdout.trim());
            if (isNaN(duration) || duration <= 0) {
                reject(new Error(`Invalid duration from ffprobe: ${stdout}`));
                return;
            }
            resolve(duration);
        });

        proc.on("error", reject);
    });
}

/**
 * Failures that mean "the text overlays could not be drawn" rather than
 * "this render is broken". Matched against ffmpeg's stderr.
 *
 * `drawtext` needs an ffmpeg built with libfreetype *and* needs the bundled
 * TTFs under `assets/fonts/` to have actually shipped with the function.
 * Neither is guaranteed by the runtime image, and when either is missing
 * ffmpeg rejects the whole filter graph — losing the video entirely over a
 * missing font.
 */
const TEXT_RENDER_FAILURE = /drawtext|freetype|fontconfig|font file|valid font/i;

/**
 * Render the branded video, retrying once without text overlays.
 *
 * A waveform-only clip is a far better outcome than no clip, so a font/drawtext
 * failure degrades instead of propagating. Every other ffmpeg failure (bad
 * input, encoder error, missing binary) is real and rethrown without a retry —
 * retrying those would just burn a second render to fail the same way.
 */
async function renderWithTextFallback(opts: FfmpegBuildOptions): Promise<void> {
    let primaryErr: unknown;
    try {
        await runFfmpeg(buildFfmpegArgs(opts));
        return;
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!TEXT_RENDER_FAILURE.test(message)) throw err;
        primaryErr = err;
        logger.warn("[videoService] Text overlays unavailable — retrying waveform-only", {
            reason: message.slice(0, 500),
        });
    }

    try {
        await runFfmpeg(buildFfmpegArgsFallback(opts));
        logger.log("[videoService] Waveform-only fallback succeeded");
    } catch (fallbackErr) {
        // Surface the original failure: if the plain render fails too, the
        // problem was never the text, and the first error is the useful one.
        logger.error("[videoService] Waveform-only fallback also failed", {
            error: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
        });
        throw primaryErr;
    }
}

/**
 * Spawn FFmpeg with the given arguments, rejecting with its stderr on a
 * non-zero exit. Retry policy lives in `renderWithTextFallback`.
 */
function runFfmpeg(args: string[]): Promise<void> {
    logger.log("[videoService] Running FFmpeg", { argCount: args.length });
    return new Promise((resolve, reject) => {
        const proc = spawn("ffmpeg", args);

        let stderr = "";
        proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });

        proc.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
            } else {
                resolve();
            }
        });

        proc.on("error", reject);
    });
}
