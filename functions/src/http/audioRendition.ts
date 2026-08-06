import { onRequest } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { buildRendition, buildContentDisposition, InvalidSourceError } from "../services/audioRendition";

/**
 * `GET /audioRendition?src=<encoded Antiphony blob URL>[&filename=<name>]` → mp3.
 *
 * Two callers, one cache:
 *
 *  - **Twilio's `<Play>`** fetches this directly. apps/telephony builds the URL
 *    at call time from the signed blob URL the routing contract hands it, so
 *    what Twilio receives is always a format it can decode — instead of the
 *    webm/opus it would otherwise render as static. No `filename`; the response
 *    stays inline.
 *  - **The creator's browser**, via the BFF's `GET /api/v1/replies/{id}/download`,
 *    which authenticates and authorizes the request, composes the name, and
 *    hands back this URL with `filename` set. That flips the response to
 *    `Content-Disposition: attachment`, so the download lands as
 *    `show-prompt-replier.mp3` rather than a bare CID.
 *
 * ## Why this is public, and why that's acceptable
 *
 * Twilio fetches `<Play>` URLs anonymously, so this endpoint cannot require a
 * bearer. Three things keep it from being a useful open transcoding proxy:
 *
 *  1. **Host + bucket allowlist** (`audioRendition.parseSourceUrl`) — `src` must
 *     be an https URL on `storage.googleapis.com`, in the Antiphony blob bucket,
 *     under `blobs/`, ending in a content address. The bucket pin is the load-
 *     bearing part: the cache key is read off the source path, so allowing any
 *     bucket would let a caller host an object named with someone else's CID and
 *     poison that prompt's rendition with audio of their choosing.
 *  2. **The source must already be readable.** Antiphony blob URLs carry a GCS
 *     signature with a short TTL. Without one the fetch 403s, so a caller can
 *     only transcode bytes they could already download.
 *  3. **`maxInstances`** caps what a determined caller can spend.
 *
 * `filename` adds no new authority: it decorates a response the caller could
 * already fetch, and it is sanitized against header injection in
 * `buildContentDisposition` rather than trusted because the BFF sent it.
 *
 * Cached by content address, so a given prompt costs one ffmpeg run ever.
 */
const RENDITION_OPTIONS = {
    memory: "1GiB",
    // ffmpeg on a voicemail-length clip is seconds; the ceiling is for a
    // cold start plus an unusually long prompt.
    timeoutSeconds: 60,
    maxInstances: 10,
    cors: false,
} as const;

/**
 * One endpoint, built twice (see the two exports below). A factory rather than
 * a shared handler constant so the request/response parameters stay
 * *contextually* typed by `onRequest` — naming those types explicitly would
 * mean importing express's, which `functions/` does not depend on directly.
 */
function renditionEndpoint() {
    return onRequest(RENDITION_OPTIONS, async (req, res) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.status(405).send("Method Not Allowed");
            return;
        }

        const src = req.query.src;
        if (typeof src !== "string" || !src) {
            res.status(400).send("Missing src");
            return;
        }

        // Optional, and absent on the telephony path: Twilio wants the audio
        // inline, and a stray `attachment` would be a behaviour change for it.
        const filename = typeof req.query.filename === "string" ? req.query.filename : null;

        try {
            const { cid, mp3 } = await buildRendition(src);

            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Content-Length", String(mp3.length));
            // Content-addressed: the bytes for a CID never change. `filename` rides
            // in the URL, so two names for one CID are two cache entries in the
            // browser but still a single transcode in the bucket.
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            res.setHeader("ETag", `"${cid}"`);
            if (filename) {
                res.setHeader("Content-Disposition", buildContentDisposition(filename));
            }

            if (req.method === "HEAD") {
                res.status(200).end();
                return;
            }
            res.status(200).end(mp3);
        } catch (err) {
            if (err instanceof InvalidSourceError) {
                logger.warn("[audioRendition] rejected source", { message: err.message });
                res.status(400).send("Invalid src");
                return;
            }
            logger.error("[audioRendition] transcode failed", { err });
            // Telephony treats a non-2xx as "unplayable" and speaks the prompt
            // title instead, so failing loudly here degrades, not breaks. The BFF's
            // download route treats it the same way and falls back to the raw blob.
            res.status(502).send("Transcode failed");
        }
    });
}

/** The canonical endpoint. New callers should use this one. */
export const audioRendition = renditionEndpoint();

/**
 * Deployed alias of `audioRendition`, kept because the function's **deployed
 * name is its URL** and Twilio holds that URL: apps/telephony reads
 * `TELEPHONY_AUDIO_FUNCTION_URL` and hands the result to `<Play>`. Dropping
 * this name would break every inbound call the moment it deployed, before
 * anyone could update the env var.
 *
 * A separately constructed endpoint rather than a re-export of the same
 * object — Firebase discovers functions by export name, and giving one
 * instance two names is not a documented-supported shape.
 *
 * Safe to remove once `TELEPHONY_AUDIO_FUNCTION_URL` points at `audioRendition`
 * in every deployed environment.
 */
export const telephonyAudio = renditionEndpoint();
