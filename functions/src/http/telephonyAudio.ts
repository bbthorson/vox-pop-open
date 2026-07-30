import { onRequest } from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import { buildRendition, InvalidSourceError } from "../services/audioRendition";

/**
 * `GET /telephonyAudio?src=<encoded Antiphony blob URL>` → mp3.
 *
 * Twilio's `<Play>` fetches this directly. apps/telephony builds the URL at call
 * time from the signed blob URL the routing contract hands it, so what Twilio
 * receives is always a format it can decode — instead of the webm/opus it
 * currently renders as static.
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
 * Cached by content address, so a given prompt costs one ffmpeg run ever.
 */
export const telephonyAudio = onRequest(
    {
        memory: "1GiB",
        // ffmpeg on a voicemail-length clip is seconds; the ceiling is for a
        // cold start plus an unusually long prompt.
        timeoutSeconds: 60,
        maxInstances: 10,
        cors: false,
    },
    async (req, res) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.status(405).send("Method Not Allowed");
            return;
        }

        const src = req.query.src;
        if (typeof src !== "string" || !src) {
            res.status(400).send("Missing src");
            return;
        }

        try {
            const { cid, mp3 } = await buildRendition(src);

            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Content-Length", String(mp3.length));
            // Content-addressed: the bytes for a CID never change.
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            res.setHeader("ETag", `"${cid}"`);

            if (req.method === "HEAD") {
                res.status(200).end();
                return;
            }
            res.status(200).end(mp3);
        } catch (err) {
            if (err instanceof InvalidSourceError) {
                logger.warn("[telephonyAudio] rejected source", { message: err.message });
                res.status(400).send("Invalid src");
                return;
            }
            logger.error("[telephonyAudio] transcode failed", { err });
            // Telephony treats a non-2xx as "unplayable" and speaks the prompt
            // title instead, so failing loudly here degrades, not breaks.
            res.status(502).send("Transcode failed");
        }
    },
);
