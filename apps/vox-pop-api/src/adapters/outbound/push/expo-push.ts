import { z } from 'zod';
import { logger } from '../../../lib/logger.js';

/**
 * Expo push service transport — the mobile half of push.
 *
 * One HTTPS POST of up to 100 messages. Expo fans out to FCM (Android) and APNs
 * (iOS) with credentials uploaded to the Expo project, so this service holds no
 * Google or Apple key. An access token is optional (`EXPO_ACCESS_TOKEN`) and only
 * needed if the project turned on "enhanced push security".
 *
 * Results are **positional** — `results[i]` is the outcome for `tokens[i]` — so
 * a caller can map a failure back to the device that caused it.
 *
 * ## Tickets, not receipts
 *
 * Expo answers a send with a *ticket* per message; delivery problems found later
 * (an APNs rejection hours on) only appear in *receipts*, fetched separately.
 * This reads tickets only. `DeviceNotRegistered` is reported on the ticket for
 * the common case (a token Expo already knows is dead), which is what pruning
 * needs; polling receipts is a follow-up if stale tokens turn out to linger.
 */

const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo's documented per-request cap. */
const MAX_PER_REQUEST = 100;

export interface ExpoMessage {
    title: string;
    body: string;
    /** Delivered to the app; the tap handler routes on it. */
    data: Record<string, string>;
    /** iOS badge count (absolute, not a delta). */
    badge?: number;
}

export type PushSendResult =
    | { success: true }
    | {
          success: false;
          /** Transport's own code, e.g. `DeviceNotRegistered`, or a status. Null if unparseable. */
          errorCode: string | null;
          message: string;
      };

const TicketSchema = z.union([
    z.object({ status: z.literal('ok') }),
    z.object({
        status: z.literal('error'),
        message: z.string().optional(),
        details: z.object({ error: z.string().optional() }).optional(),
    }),
]);
const ResponseSchema = z.object({ data: z.array(TicketSchema) });

function failAll(count: number, errorCode: string | null, message: string): PushSendResult[] {
    return Array.from({ length: count }, () => ({ success: false as const, errorCode, message }));
}

async function sendChunk(tokens: string[], message: ExpoMessage, accessToken: string | undefined): Promise<PushSendResult[]> {
    try {
        const res = await fetch(EXPO_SEND_URL, {
            method: 'POST',
            headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
            },
            body: JSON.stringify(
                tokens.map((to) => ({
                    to,
                    title: message.title,
                    body: message.body,
                    data: message.data,
                    sound: 'default',
                    ...(message.badge === undefined ? {} : { badge: message.badge }),
                })),
            ),
        });
        if (!res.ok) return failAll(tokens.length, `http_${res.status}`, `Expo push service answered ${res.status}`);

        const parsed = ResponseSchema.safeParse(await res.json());
        if (!parsed.success || parsed.data.data.length !== tokens.length) {
            return failAll(tokens.length, null, 'Unexpected response from the Expo push service');
        }
        return parsed.data.data.map((ticket): PushSendResult =>
            ticket.status === 'ok'
                ? { success: true }
                : {
                      success: false,
                      errorCode: ticket.details?.error ?? null,
                      message: ticket.message ?? 'Expo reported an error',
                  },
        );
    } catch (err) {
        logger.warn({ err }, '[expo-push] request failed');
        return failAll(tokens.length, null, err instanceof Error ? err.message : 'Network error');
    }
}

/** Send one message to each Expo push token. Positional results. */
export async function sendExpoPush(
    tokens: string[],
    message: ExpoMessage,
    accessToken: string | undefined = process.env.EXPO_ACCESS_TOKEN?.trim() || undefined,
): Promise<PushSendResult[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < tokens.length; i += MAX_PER_REQUEST) chunks.push(tokens.slice(i, i + MAX_PER_REQUEST));
    const results = await Promise.all(chunks.map((chunk) => sendChunk(chunk, message, accessToken)));
    return results.flat();
}
