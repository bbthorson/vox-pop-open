import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { logger } from './lib/logger.js';
import { renditionCache, type RenditionCache } from './lib/rendition-cache.js';

/**
 * Audio renditions — webm/opus → mp3.
 *
 * Ported unchanged in behaviour from `functions/src/services/audioRendition.ts`
 * (Phase A step 3 of `specs/future/cloudflare-migration.md`). What changed is
 * only the surroundings: `firebase-functions/logger` → pino, and
 * `admin.storage()` → the `RenditionCache` port. The parsing, the SSRF
 * allowlist, the header sanitising, and the ffmpeg invocation are byte-identical
 * to the version that served production, deliberately — this move is about
 * where the code runs, not what it does.
 *
 * Why: audio is recorded in the browser with `MediaRecorder`, which emits
 * webm/opus. The canonical blob must NOT be re-encoded: Antiphony
 * content-addresses audio, so changing the bytes changes the CID and breaks the
 * atproto blob ref plus the dedup and idempotency that ride on it. So we derive
 * a rendition instead and leave the original alone.
 *
 * **Two consumers, one transcode.**
 *
 *  1. **Telephony** — Twilio's `<Play>` cannot decode webm/opus, and does not
 *     say so: it plays static (see `apps/telephony/src/lib/playable-audio.ts`).
 *     This is the original reason the service exists.
 *  2. **Creator downloads** — webm/opus does not import natively into Premiere,
 *     Pro Tools, or Logic, so "download the reply and drop it into your edit"
 *     only worked for half the market. The BFF's reply-download route hands the
 *     browser a rendition URL carrying a `filename`, so the download arrives as
 *     a named mp3 instead of a bare CID.
 *
 * The CID is a content address, so the cache key is exact by construction: a
 * given blob transcodes once, ever, and a changed prompt is simply a different
 * CID.
 */

/** Filename cap for the `Content-Disposition` header, extension included. */
const MAX_DISPOSITION_LENGTH = 120;

/**
 * Hosts we will fetch source audio from.
 *
 * This is the SSRF boundary. The handler takes a URL from its caller, so
 * without an allowlist this function would fetch anything reachable from
 * Google's network — including metadata endpoints — and hand back the body.
 *
 * ⚠️ Hardcoded, while the bucket below is env-overridable. That asymmetry is a
 * known Phase E coupling: when Antiphony's blobs move to R2 the host changes
 * too, and this set has to change with it or every transcode fails the
 * allowlist. See the migration spec § 9 and its risk-table row.
 */
const ALLOWED_SOURCE_HOSTS = new Set(['storage.googleapis.com']);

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
const ALLOWED_SOURCE_BUCKET =
    process.env.ANTIPHONY_BLOB_BUCKET ?? 'antiphony-core.firebasestorage.app';

/** mp3 encode settings. Mono 22.05kHz/64kbps is transparent for speech and small. */
const FFMPEG_ARGS = ['-vn', '-ac', '1', '-ar', '22050', '-b:a', '64k', '-f', 'mp3'];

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
        throw new InvalidSourceError('src is not a valid URL');
    }

    if (url.protocol !== 'https:') {
        throw new InvalidSourceError('src must be https');
    }
    if (!ALLOWED_SOURCE_HOSTS.has(url.hostname)) {
        throw new InvalidSourceError(`src host not allowed: ${url.hostname}`);
    }

    // Path shape: /<bucket>/blobs/<collection>/<cid>
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments[0] !== ALLOWED_SOURCE_BUCKET) {
        throw new InvalidSourceError(`src bucket not allowed: ${segments[0] ?? '(none)'}`);
    }
    if (segments[1] !== 'blobs') {
        throw new InvalidSourceError('src is not a blob path');
    }

    const cid = segments[segments.length - 1] ?? '';
    // Content addresses only. Keeps the cache key out of the caller's control
    // and stops path traversal reaching the bucket write below.
    if (!/^[a-z0-9]{16,128}$/i.test(cid)) {
        throw new InvalidSourceError('src path does not end in a content address');
    }

    return { url, cid };
}

/**
 * Build a `Content-Disposition: attachment` header for a caller-supplied name.
 *
 * **This is a header-injection boundary.** The name originates in a prompt
 * title and a replier handle — user-authored text — and arrives here as a query
 * parameter on a *public, unauthenticated* endpoint, so it must be treated as
 * hostile regardless of who the BFF meant to send. Two independent defences:
 *
 *  - The `filename=` token is reduced to an **allowlist** of `[A-Za-z0-9._-]`.
 *    A CR, an LF, a `"`, or a `\` cannot survive that, so the quoted-string
 *    cannot be broken out of and a second header cannot be spliced in.
 *  - The `filename*=` token is RFC 5987 percent-encoded. `encodeURIComponent`
 *    leaves `'()*` alone and those are **not** `attr-char` — `'` in particular
 *    is the parameter's own delimiter — so they get escaped explicitly.
 *
 * Both are emitted: `filename*` gives non-Latin names a faithful rendering in
 * every current browser, and `filename` is the fallback for anything that
 * doesn't implement RFC 5987.
 */
export function buildContentDisposition(requested: string): string {
    const trimmed = requested
        // Control characters first — everything downstream assumes they're gone.
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, '')
        // Path separators would let a name imply a directory to some clients.
        .replace(/[\\/]/g, '-')
        .trim()
        .slice(0, MAX_DISPOSITION_LENGTH);

    const named = trimmed.length > 0 ? trimmed : 'audio';
    const withExtension = /\.mp3$/i.test(named) ? named : `${named}.mp3`;

    const asciiFallback = withExtension.replace(/[^A-Za-z0-9._-]/g, '_');
    const encoded = encodeURIComponent(withExtension).replace(
        /['()*]/g,
        (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );

    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/** Run ffmpeg over a local file, resolving the mp3 bytes. */
function runFfmpeg(inputPath: string, outputPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const proc = spawn('ffmpeg', ['-y', '-i', inputPath, ...FFMPEG_ARGS, outputPath]);

        let stderr = '';
        proc.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString();
        });

        proc.on('error', (err) => reject(err));
        proc.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
                return;
            }
            resolve();
        });
    });
}

/**
 * Assert that an `ffmpeg` binary exists on PATH, for the startup probe.
 *
 * **This check exists because the dependency is invisible.** `runFfmpeg` above
 * spawns a bare `ffmpeg`, and nothing in `package.json` declares one — as a
 * Firebase Function it worked only because Google's Node runtime image happened
 * to ship the binary. Moving to our own container removes that accident, and
 * `node:22-slim` (what the rest of this monorepo builds on) has no ffmpeg at
 * all.
 *
 * A missing binary is otherwise **undetectable until the first cache miss**,
 * which on this workload could be weeks after the deploy — and the first
 * symptom would be static played to a caller. So the image asserts at build
 * time (`Dockerfile.audio-rendition`) and the process asserts at startup here.
 * Belt and braces on purpose: the build check catches a bad image, this catches
 * a good image run somewhere unexpected.
 */
export function ffmpegAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
        const proc = spawn('ffmpeg', ['-version']);
        proc.on('error', () => resolve(false));
        proc.on('close', (code) => resolve(code === 0));
    });
}

/**
 * Fetch the source audio, transcode it to mp3, and cache the result.
 *
 * Returns the mp3 bytes. Safe to call concurrently for the same CID: two racing
 * calls both transcode and both write, but the bytes are deterministic for a
 * given input, so the loser of the race overwrites with identical content.
 *
 * `cache` is injectable for tests only; production always uses the module
 * binding, which is where the R2 swap lands.
 */
export async function buildRendition(
    sourceUrl: string,
    cache: RenditionCache = renditionCache,
): Promise<{ cid: string; mp3: Buffer }> {
    const { url, cid } = parseSourceUrl(sourceUrl);

    const cached = await cache.read(cid);
    if (cached) {
        logger.info({ cid }, '[rendition] cache hit');
        return { cid, mp3: cached };
    }

    const res = await fetch(url.toString());
    if (!res.ok) {
        throw new InvalidSourceError(`source fetch failed: ${res.status}`);
    }
    const sourceBytes = Buffer.from(await res.arrayBuffer());

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rendition-'));
    const inputPath = path.join(workDir, `${randomUUID()}.src`);
    const outputPath = path.join(workDir, `${randomUUID()}.mp3`);

    try {
        fs.writeFileSync(inputPath, sourceBytes);
        await runFfmpeg(inputPath, outputPath);
        const mp3 = fs.readFileSync(outputPath);

        await cache.write(cid, mp3);
        logger.info(
            { cid, sourceBytes: sourceBytes.length, mp3Bytes: mp3.length },
            '[rendition] built',
        );

        return { cid, mp3 };
    } finally {
        // Instances are reused; leaked temp files would accumulate until the
        // container is recycled.
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}
