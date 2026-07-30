import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * Telephony audio renditions — webm/opus → mp3.
 *
 * Why: prompt audio is recorded in the browser with `MediaRecorder`, which
 * emits webm/opus. Twilio's `<Play>` cannot decode that, and does not say so —
 * it plays static (see `apps/telephony/src/lib/playable-audio.ts`). The canonical
 * blob must NOT be re-encoded: Antiphony content-addresses audio, so changing
 * the bytes changes the CID and breaks the atproto blob ref plus the dedup and
 * idempotency that ride on it. So we derive a rendition instead and leave the
 * original alone.
 *
 * Cached in the default bucket at `renditions/telephony/{cid}.mp3`. The CID is
 * a content address, so the cache key is exact by construction — a given blob
 * transcodes once, ever, and a changed prompt is simply a different CID.
 */

/** Where renditions live. Not user-writable; only this service produces them. */
const RENDITION_PREFIX = "renditions/telephony";

/**
 * Hosts we will fetch source audio from.
 *
 * This is the SSRF boundary. The handler takes a URL from its caller, so
 * without an allowlist this function would fetch anything reachable from
 * Google's network — including metadata endpoints — and hand back the body.
 */
const ALLOWED_SOURCE_HOSTS = new Set(["storage.googleapis.com"]);

/**
 * The one bucket whose objects may be transcoded.
 *
 * Host-only allowlisting is NOT enough, and the reason is subtle. The cache key
 * is the CID read off the source URL's own path, so a caller who can name the
 * path can name the cache key. Anyone can create a public `storage.googleapis.com`
 * bucket and put an object in it called `blobs/voxpop/<someone-else's-CID>`.
 * Pointing `src` at that would pass a host-only check, transcode attacker bytes,
 * and write them to `renditions/telephony/<victim CID>.mp3` — which is served
 * `immutable` from then on. The result is arbitrary audio played to the victim's
 * callers. Pinning the bucket removes the attacker's ability to author the source
 * at all, which is what actually closes it.
 */
const ALLOWED_SOURCE_BUCKET = process.env.ANTIPHONY_BLOB_BUCKET ?? "antiphony-core.firebasestorage.app";

/** mp3 encode settings. Mono 22.05kHz/64kbps is transparent for speech and small. */
const FFMPEG_ARGS = ["-vn", "-ac", "1", "-ar", "22050", "-b:a", "64k", "-f", "mp3"];

export class InvalidSourceError extends Error {}

/**
 * Validate a source URL and recover the content address from it.
 *
 * Antiphony blob URLs look like `/blobs/voxpop/bafkrei...?<signature>`. The
 * last path segment is the CID, which becomes the cache key.
 */
export function parseSourceUrl(raw: string): { url: URL; cid: string } {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new InvalidSourceError("src is not a valid URL");
    }

    if (url.protocol !== "https:") {
        throw new InvalidSourceError("src must be https");
    }
    if (!ALLOWED_SOURCE_HOSTS.has(url.hostname)) {
        throw new InvalidSourceError(`src host not allowed: ${url.hostname}`);
    }

    // Path shape: /<bucket>/blobs/<collection>/<cid>
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] !== ALLOWED_SOURCE_BUCKET) {
        throw new InvalidSourceError(`src bucket not allowed: ${segments[0] ?? "(none)"}`);
    }
    if (segments[1] !== "blobs") {
        throw new InvalidSourceError("src is not a blob path");
    }

    const cid = segments[segments.length - 1] ?? "";
    // Content addresses only. Keeps the cache key out of the caller's control
    // and stops path traversal reaching the bucket write below.
    if (!/^[a-z0-9]{16,128}$/i.test(cid)) {
        throw new InvalidSourceError("src path does not end in a content address");
    }

    return { url, cid };
}

/** The cached rendition for a CID, or null when it hasn't been built yet. */
export async function readCachedRendition(cid: string): Promise<Buffer | null> {
    const file = admin.storage().bucket().file(`${RENDITION_PREFIX}/${cid}.mp3`);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [buf] = await file.download();
    return buf;
}

async function writeCachedRendition(cid: string, mp3: Buffer): Promise<void> {
    const file = admin.storage().bucket().file(`${RENDITION_PREFIX}/${cid}.mp3`);
    await file.save(mp3, { contentType: "audio/mpeg", resumable: false });
}

/** Run ffmpeg over a local file, resolving the mp3 bytes. */
function runFfmpeg(inputPath: string, outputPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const proc = spawn("ffmpeg", ["-y", "-i", inputPath, ...FFMPEG_ARGS, outputPath]);

        let stderr = "";
        proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });

        proc.on("error", (err) => reject(err));
        proc.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
                return;
            }
            resolve();
        });
    });
}

/**
 * Fetch the source audio, transcode it to mp3, and cache the result.
 *
 * Returns the mp3 bytes. Safe to call concurrently for the same CID: two racing
 * calls both transcode and both write, but the bytes are deterministic for a
 * given input, so the loser of the race overwrites with identical content.
 */
export async function buildRendition(sourceUrl: string): Promise<{ cid: string; mp3: Buffer }> {
    const { url, cid } = parseSourceUrl(sourceUrl);

    const cached = await readCachedRendition(cid);
    if (cached) {
        logger.info("[rendition] cache hit", { cid });
        return { cid, mp3: cached };
    }

    const res = await fetch(url.toString());
    if (!res.ok) {
        throw new InvalidSourceError(`source fetch failed: ${res.status}`);
    }
    const sourceBytes = Buffer.from(await res.arrayBuffer());

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "rendition-"));
    const inputPath = path.join(workDir, `${randomUUID()}.src`);
    const outputPath = path.join(workDir, `${randomUUID()}.mp3`);

    try {
        fs.writeFileSync(inputPath, sourceBytes);
        await runFfmpeg(inputPath, outputPath);
        const mp3 = fs.readFileSync(outputPath);

        await writeCachedRendition(cid, mp3);
        logger.info("[rendition] built", { cid, sourceBytes: sourceBytes.length, mp3Bytes: mp3.length });

        return { cid, mp3 };
    } finally {
        // Instances are reused; leaked temp files would accumulate until the
        // container is recycled.
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}
