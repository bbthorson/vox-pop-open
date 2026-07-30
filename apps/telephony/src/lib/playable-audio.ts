import { logger } from './logger.js';

/**
 * Can Twilio's `<Play>` actually decode this audio?
 *
 * Why this exists: prompt audio is recorded in the browser with `MediaRecorder`,
 * which emits **webm/opus** — a format `<Play>` cannot decode. Twilio does not
 * reject it: it fetches the URL, returns no error notification, and plays
 * roughly a minute of static at the caller. That failure is invisible from the
 * Twilio debugger, so nothing upstream ever learns the prompt didn't play.
 *
 * The routing contract (`GET /system/voicemail/routing`) is deliberately
 * channel-agnostic and carries no mime type — `AudioEmbedViewSchema` has `url`
 * but no `mimeType` — so telephony cannot be *told* the format and has to look.
 * Keeping the check here is consistent with that boundary: "which formats can I
 * play" is a Twilio-shaped question, and Twilio-shaped questions belong to the
 * channel, not to the shared contract.
 */

/**
 * Content types `<Play>` decodes, per Twilio's TwiML Voice docs. Anything else —
 * notably `audio/webm` and `audio/ogg` — renders as noise.
 */
const TWILIO_PLAYABLE_TYPES = new Set([
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/wave',
    'audio/x-wav',
    'audio/aiff',
    'audio/x-aiff',
    'audio/x-aifc',
    'audio/gsm',
    'audio/x-gsm',
    'audio/ulaw',
    'audio/basic',
]);

/** A caller is on the line — never spend more than this deciding. */
const PROBE_TIMEOUT_MS = 2000;

/**
 * Probe the audio URL and report whether Twilio can play it.
 *
 * Uses a **ranged GET** rather than HEAD: these are GCS signed URLs, and a
 * signature issued for GET does not authorize HEAD (GCS answers 403). Asking
 * for one byte gets us the `Content-Type` header for effectively the cost of a
 * round trip.
 *
 * Fails **closed** — a timeout, a non-2xx, or a missing header all return
 * false. The cost of a wrong `false` is the caller hearing the prompt's title
 * spoken instead of its audio; the cost of a wrong `true` is a minute of static.
 */
export async function isTwilioPlayable(
    url: string,
    opts: { method?: 'GET' | 'HEAD'; timeoutMs?: number } = {},
): Promise<boolean> {
    const method = opts.method ?? 'GET';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? PROBE_TIMEOUT_MS);

    try {
        const res = await fetch(url, {
            method,
            // Only meaningful on the GET path; HEAD returns headers regardless.
            ...(method === 'GET' ? { headers: { Range: 'bytes=0-0' } } : {}),
            signal: controller.signal,
        });

        // 206 for an honored range, 200 if the server ignored it. Either is fine
        // — we only came for the header.
        if (!res.ok && res.status !== 206) {
            logger.warn({ status: res.status }, '[audio] probe failed; treating as unplayable');
            return false;
        }

        const contentType = (res.headers.get('content-type') ?? '')
            .split(';')[0]
            .trim()
            .toLowerCase();

        if (!contentType) {
            logger.warn('[audio] no content-type on prompt audio; treating as unplayable');
            return false;
        }

        const playable = TWILIO_PLAYABLE_TYPES.has(contentType);
        if (!playable) {
            logger.warn({ contentType }, '[audio] prompt audio is not a Twilio-playable type');
        }
        return playable;
    } catch (err) {
        logger.warn({ err }, '[audio] probe errored; treating as unplayable');
        return false;
    } finally {
        clearTimeout(timer);
    }
}
