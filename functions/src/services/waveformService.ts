import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { resolveStorageLocation } from "../utils/storage";

export interface WaveformResult {
    /** Normalized peak values (0–1) for visualization. */
    peaks: number[];
    /** Duration of the decoded audio in seconds (derived from PCM buffer length). */
    durationSec: number;
}

/**
 * Compute waveform peaks and duration from an audio file stored in Cloud Storage.
 *
 * Uses ffmpeg (pre-installed in Cloud Functions runtime) to decode audio to
 * raw 16-bit PCM mono at 8kHz, then computes RMS amplitude per bin.
 *
 * @returns Peaks array + duration in seconds, or null on failure.
 */
export async function computePeaks(
    audioUrl?: string,
    storagePath?: string,
    numBins = 200,
): Promise<WaveformResult | null> {
    const location = resolveStorageLocation(audioUrl, storagePath);
    if (!location) {
        logger.warn("[waveformService] Could not resolve storage location");
        return null;
    }

    const tmpFile = path.join(os.tmpdir(), `${randomUUID()}.audio`);

    try {
        // Download audio from GCS
        await admin
            .storage()
            .bucket(location.bucket)
            .file(location.path)
            .download({ destination: tmpFile });

        // Decode to raw PCM via ffmpeg (mono, 8kHz, 16-bit signed little-endian)
        const pcmBuffer = await ffmpegToPcm(tmpFile);

        if (!pcmBuffer || pcmBuffer.length < 2) {
            logger.warn("[waveformService] ffmpeg produced empty PCM output");
            return null;
        }

        // Parse as Int16 samples
        const samples = new Int16Array(
            pcmBuffer.buffer,
            pcmBuffer.byteOffset,
            Math.floor(pcmBuffer.length / 2),
        );

        if (samples.length === 0) {
            return null;
        }

        // Duration is derived directly from the PCM buffer: samples / sampleRate.
        // The ffmpeg args below fix sampleRate at 8000 Hz mono.
        const durationSec = samples.length / 8000;

        // Compute RMS per bin
        const effectiveBins = Math.min(numBins, samples.length);
        const samplesPerBin = Math.floor(samples.length / effectiveBins);
        const peaks: number[] = [];

        for (let i = 0; i < effectiveBins; i++) {
            const start = i * samplesPerBin;
            const end = Math.min(start + samplesPerBin, samples.length);
            let sumSquares = 0;
            for (let j = start; j < end; j++) {
                const normalized = samples[j] / 32768;
                sumSquares += normalized * normalized;
            }
            peaks.push(Math.sqrt(sumSquares / (end - start)));
        }

        // Normalize to 0–1 and round
        const maxPeak = Math.max(...peaks);
        if (maxPeak === 0) {
            return { peaks: peaks.map(() => 0), durationSec };
        }

        return {
            peaks: peaks.map((p) => Math.round((p / maxPeak) * 100) / 100),
            durationSec,
        };
    } catch (error) {
        logger.error("[waveformService] Peak computation failed:", error);
        return null;
    } finally {
        try {
            fs.unlinkSync(tmpFile);
        } catch {
            // Temp file cleanup is best-effort
        }
    }
}

/**
 * Decode an audio file to raw 16-bit signed PCM mono at 8kHz using ffmpeg.
 * Pipes output to stdout to avoid writing a second temp file.
 */
function ffmpegToPcm(inputPath: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        const proc = spawn("ffmpeg", [
            "-i", inputPath,
            "-ac", "1",          // mono
            "-ar", "8000",       // 8kHz sample rate
            "-f", "s16le",       // raw 16-bit signed little-endian
            "-acodec", "pcm_s16le",
            "-loglevel", "error",
            "pipe:1",            // output to stdout
        ]);

        proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));

        let stderr = "";
        proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });

        proc.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
            } else {
                resolve(Buffer.concat(chunks));
            }
        });

        proc.on("error", reject);
    });
}
