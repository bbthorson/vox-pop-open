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
 * ## Tickets and receipts
 *
 * Expo answers a send with a *ticket* per message. `DeviceNotRegistered` is
 * reported there for a token Expo already knows is dead, and the sender prunes
 * on it at once. A rejection only APNs or FCM discovers (an uninstalled iOS app
 * is the usual one) arrives later, in a *receipt* fetched by ticket id: an `ok`
 * ticket carries that id, the sender stores it (`push_receipts`), and the hourly
 * receipt sweep (`lib/push-receipt-sweep.ts`) reads it back through
 * `fetchExpoReceipts` below.
 */

const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
/** Expo's documented per-request cap. */
const MAX_PER_REQUEST = 100;
/** Expo's documented cap on ids per receipts request. */
const MAX_RECEIPT_IDS = 1000;

/** The one error, on a ticket or a receipt, that means the device itself is gone. */
export const EXPO_DEVICE_GONE = 'DeviceNotRegistered';

export interface ExpoMessage {
    title: string;
    body: string;
    /** Delivered to the app; the tap handler routes on it. */
    data: Record<string, string>;
    /** iOS badge count (absolute, not a delta). */
    badge?: number;
}

export type PushSendResult =
    | {
          success: true;
          /** Expo's ticket id, for fetching the receipt later. Absent on Web Push and if Expo sent none. */
          ticketId?: string;
      }
    | {
          success: false;
          /** Transport's own code, e.g. `DeviceNotRegistered`, or a status. Null if unparseable. */
          errorCode: string | null;
          message: string;
      };

const ErrorOutcomeSchema = z.object({
    status: z.literal('error'),
    message: z.string().optional(),
    details: z.object({ error: z.string().optional() }).optional(),
});
const TicketSchema = z.union([z.object({ status: z.literal('ok'), id: z.string().optional() }), ErrorOutcomeSchema]);
const ResponseSchema = z.object({ data: z.array(TicketSchema) });
/** Receipts come back keyed by ticket id; an id with no receipt yet is simply absent. */
const ReceiptsResponseSchema = z.object({
    data: z.record(z.string(), z.union([z.object({ status: z.literal('ok') }), ErrorOutcomeSchema])),
});

function authHeaders(accessToken: string | undefined): Record<string, string> {
    return {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    };
}

function defaultAccessToken(): string | undefined {
    return process.env.EXPO_ACCESS_TOKEN?.trim() || undefined;
}

function failAll(count: number, errorCode: string | null, message: string): PushSendResult[] {
    return Array.from({ length: count }, () => ({ success: false as const, errorCode, message }));
}

async function sendChunk(tokens: string[], message: ExpoMessage, accessToken: string | undefined): Promise<PushSendResult[]> {
    try {
        const res = await fetch(EXPO_SEND_URL, {
            method: 'POST',
            headers: authHeaders(accessToken),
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
                ? ticket.id === undefined
                    ? { success: true }
                    : { success: true, ticketId: ticket.id }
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
    accessToken: string | undefined = defaultAccessToken(),
): Promise<PushSendResult[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < tokens.length; i += MAX_PER_REQUEST) chunks.push(tokens.slice(i, i + MAX_PER_REQUEST));
    const results = await Promise.all(chunks.map((chunk) => sendChunk(chunk, message, accessToken)));
    return results.flat();
}

/** A receipt's outcome: delivered to APNs/FCM, or the transport's error code (null if Expo gave none). */
export type ExpoReceipt = { ok: true } | { ok: false; errorCode: string | null; message: string };

/**
 * Fetch receipts for ticket ids. The map holds only the ids Expo answered for:
 * an id that is absent has no receipt *yet* (or no longer), not a failure.
 *
 * Throws on a transport failure or an unparseable answer, unlike the sender:
 * the caller is a sweep that keeps the tickets and retries next pass, so it
 * must be able to tell "no receipts" from "could not ask".
 */
export async function fetchExpoReceipts(
    ticketIds: string[],
    accessToken: string | undefined = defaultAccessToken(),
): Promise<Map<string, ExpoReceipt>> {
    const receipts = new Map<string, ExpoReceipt>();
    for (let i = 0; i < ticketIds.length; i += MAX_RECEIPT_IDS) {
        const ids = ticketIds.slice(i, i + MAX_RECEIPT_IDS);
        const res = await fetch(EXPO_RECEIPTS_URL, {
            method: 'POST',
            headers: authHeaders(accessToken),
            body: JSON.stringify({ ids }),
        });
        if (!res.ok) throw new Error(`Expo receipts service answered ${res.status}`);
        const parsed = ReceiptsResponseSchema.parse(await res.json());
        for (const [id, receipt] of Object.entries(parsed.data)) {
            receipts.set(
                id,
                receipt.status === 'ok'
                    ? { ok: true }
                    : {
                          ok: false,
                          errorCode: receipt.details?.error ?? null,
                          message: receipt.message ?? 'Expo reported an error',
                      },
            );
        }
    }
    return receipts;
}
