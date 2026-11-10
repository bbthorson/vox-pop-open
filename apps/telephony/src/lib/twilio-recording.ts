import { logger } from './logger.js';

/**
 * Fetch a Twilio recording's bytes (Stream 4 F7 C).
 *
 * The provider-specific half of the voicemail write. It lives here, in the one
 * service that already holds Twilio credentials, precisely so it does NOT live
 * in the BFF: the alternative design (hand the BFF a `RecordingUrl` and let it
 * fetch) would have meant moving Twilio's auth token into the BFF *and* giving
 * the BFF an authenticated fetch-arbitrary-URL primitive. The BFF takes bytes.
 *
 * ## The URL
 *
 * Twilio's `RecordingUrl` webhook param carries no file extension; appending
 * one selects the format. We ask for `.mp3` (`audio/mpeg`) — it's on the BFF's
 * allowed-type list, and it's an order of magnitude smaller over the wire than
 * the `.wav` alternative for speech.
 *
 * ## The 404 race
 *
 * Twilio fires the recording webhook the moment the caller hangs up, which can
 * beat its own media store: the first GET then 404s on a recording that will
 * exist a second later. So a 404 is retried with backoff rather than treated as
 * fatal — dropping a voicemail because we asked half a second early would be an
 * unforgivable way to lose someone's message. Any other status fails fast.
 */

const RECORDING_FETCH_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;
const RETRY_BACKOFF_MS = [500, 1500, 3000];

/** What we ask Twilio for, and therefore what we hand the BFF. */
export const RECORDING_MIME_TYPE = 'audio/mpeg';

export class RecordingFetchError extends Error {
    constructor(
        public readonly status: number | null,
        message: string,
    ) {
        super(message);
        this.name = 'RecordingFetchError';
    }
}

function twilioCredentials(): { accountSid: string; authToken: string } {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (!accountSid || !authToken) {
        throw new Error(
            'TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN are not set — telephony cannot fetch recordings',
        );
    }
    return { accountSid, authToken };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Download a recording as an `audio/mpeg` `Blob`, ready to hand straight to the
 * BFF's multipart upload.
 *
 * `recordingUrl` is Twilio's extension-less URL from the webhook. Media fetches
 * are authenticated with the account's basic-auth credentials — Twilio *can* be
 * configured to serve media publicly, but we never rely on that: a voicemail is
 * private, and an account whose media requires auth must not silently start
 * failing.
 */
export async function fetchTwilioRecording(recordingUrl: string): Promise<Blob> {
    const { accountSid, authToken } = twilioCredentials();

    let parsed: URL;
    try {
        parsed = new URL(recordingUrl);
    } catch {
        throw new RecordingFetchError(400, 'Invalid recording URL');
    }

    if (parsed.protocol !== 'https:') {
        throw new RecordingFetchError(400, 'Recording URL must use HTTPS');
    }

    if (parsed.hostname !== 'api.twilio.com') {
        throw new RecordingFetchError(400, `Recording URL must be on api.twilio.com (got ${parsed.hostname})`);
    }

    // Scoped to OUR account, not just "a recording": the request below carries
    // this account's basic-auth credentials, and they go to no other account's
    // resources. (A second `|| includes('/Recordings/')` clause used to make the
    // account half of this check dead.)
    if (!parsed.pathname.includes(`/Accounts/${accountSid}/Recordings/`)) {
        throw new RecordingFetchError(400, "Recording URL must point to a recording on this service's Twilio account");
    }

    // Guard against a recording URL that already carries a format suffix.
    const url = /\.(mp3|wav)$/i.test(recordingUrl) ? recordingUrl : `${recordingUrl}.mp3`;
    const authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;

    let lastStatus: number | null = null;
    let lastError: unknown;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        if (attempt > 0) {
            await sleep(RETRY_BACKOFF_MS[attempt - 1]);
        }

        // A transport failure is exactly as transient as the 404 below — a dropped
        // connection or a timeout on one attempt says nothing about the next. Retry
        // it too, or the whole retry ladder is defeated by the first network blip
        // and we lose the message anyway.
        let res: Response;
        try {
            res = await fetch(url, {
                headers: { authorization },
                signal: AbortSignal.timeout(RECORDING_FETCH_TIMEOUT_MS),
            });
        } catch (err) {
            lastError = err;
            logger.warn({ err, url, attempt }, '[twilio-recording] fetch failed or timed out; retrying');
            continue;
        }

        if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength === 0) {
                // A zero-byte 200 is Twilio still assembling the file. Same race
                // as the 404, same treatment — an empty blob would sail through
                // the upload and land as a silent, un-playable "voicemail".
                lastStatus = 200;
                logger.warn({ url, attempt }, '[twilio-recording] empty recording body; retrying');
                continue;
            }
            return new Blob([bytes], { type: RECORDING_MIME_TYPE });
        }

        lastStatus = res.status;

        if (res.status !== 404) {
            throw new RecordingFetchError(res.status, `Twilio returned ${res.status} for the recording`);
        }

        logger.warn({ url, attempt }, '[twilio-recording] recording not ready yet (404); retrying');
    }

    // Distinguish "Twilio never produced the file" from "we could never reach
    // Twilio" — they point at completely different things to go look at, and
    // collapsing them into one message would send the next person to the wrong one.
    const cause = lastError instanceof Error ? `: ${lastError.message}` : '';
    throw new RecordingFetchError(
        lastStatus,
        lastStatus === null && lastError
            ? `Twilio recording could not be fetched after ${MAX_ATTEMPTS} attempts${cause}`
            : `Twilio recording was still unavailable after ${MAX_ATTEMPTS} attempts`,
    );
}
