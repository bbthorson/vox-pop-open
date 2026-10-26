import { EXPO_DEVICE_GONE, fetchExpoReceipts } from '../adapters/outbound/push/expo-push.js';
import {
    deleteExpiredPushTickets,
    deletePushTickets,
    disablePushDevice,
    listDuePushTickets,
} from './ports/bindings.js';
import { isNeonConfigured } from './neon.js';
import { logger } from './logger.js';

/**
 * Prune Expo devices that APNs or FCM rejected after Expo accepted the message.
 *
 * The sender prunes on a `DeviceNotRegistered` *ticket* at once; this is the
 * other half, for the rejection that only shows up in the *receipt*
 * (`migrations/0014_push_receipts.sql` explains the split). Without it a device
 * whose app was uninstalled keeps a row, and every later reply pushes to it.
 *
 * Runs on the hourly cron beside the TTL sweep (`worker.ts`). Expo has a receipt
 * about 15 minutes after the send and keeps it 24 hours, so an hourly pass sees
 * each ticket about 23 times before it ages out — a failed pass costs nothing
 * but a delay.
 *
 * A ticket is deleted once Expo answers for it, ok or not. One with no answer
 * yet stays for the next pass; one past 24 hours is dropped unread.
 */

const RECEIPT_READY_MS = 15 * 60 * 1000;
const RECEIPT_KEPT_MS = 24 * 60 * 60 * 1000;
/** Tickets read per pass. Bounds the pass; the rest wait an hour. */
const BATCH = 1000;

export interface PushReceiptSweepResult {
    checked: number;
    pruned: number;
    expired: number;
}

export async function runPushReceiptSweep(now: Date = new Date()): Promise<PushReceiptSweepResult> {
    if (!isNeonConfigured()) return { checked: 0, pruned: 0, expired: 0 };

    const expiredBefore = new Date(now.getTime() - RECEIPT_KEPT_MS);
    const expired = await deleteExpiredPushTickets(expiredBefore);

    const due = await listDuePushTickets(new Date(now.getTime() - RECEIPT_READY_MS), expiredBefore, BATCH);
    if (due.length === 0) return { checked: 0, pruned: 0, expired };

    const receipts = await fetchExpoReceipts(due.map((t) => t.ticketId));

    let pruned = 0;
    const answered: string[] = [];
    for (const ticket of due) {
        const receipt = receipts.get(ticket.ticketId);
        if (!receipt) continue;
        answered.push(ticket.ticketId);
        if (receipt.ok) continue;
        logger.warn(
            { uid: ticket.uid, token: ticket.token, errorCode: receipt.errorCode, message: receipt.message },
            '[push-receipts] delivery failed',
        );
        // Only a gone device is pruned, for the reason `isGone` in
        // `reply-notifications.ts` gives: anything else says nothing about the device.
        if (receipt.errorCode === EXPO_DEVICE_GONE) {
            await disablePushDevice(ticket.uid, 'expo', ticket.token);
            pruned += 1;
        }
    }
    await deletePushTickets(answered);

    return { checked: answered.length, pruned, expired };
}
