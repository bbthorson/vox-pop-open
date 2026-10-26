import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows } from '../../../lib/sql-rows.js';

/**
 * Expo push tickets waiting for a receipt — Postgres `push_receipts`
 * (`migrations/0014_push_receipts.sql`, which explains the ticket/receipt split).
 *
 * Written by the sender after a send Expo accepted, read and emptied by the
 * hourly receipt sweep (`lib/push-receipt-sweep.ts`).
 */

export interface PendingPushTicket {
    ticketId: string;
    uid: string;
    token: string;
}

const TicketRowSchema = z.object({ ticket_id: z.string(), uid: z.string(), token: z.string() });

/** Remember accepted tickets so their receipts can be checked later. Idempotent per ticket id. */
export async function recordPushTickets(uid: string, tickets: Array<{ ticketId: string; token: string }>): Promise<void> {
    if (tickets.length === 0) return;
    await getSql()`
        INSERT INTO push_receipts (ticket_id, uid, token)
        SELECT t.ticket_id, ${uid}, t.token
        FROM unnest(${tickets.map((t) => t.ticketId)}::text[], ${tickets.map((t) => t.token)}::text[])
            AS t(ticket_id, token)
        ON CONFLICT (ticket_id) DO NOTHING
    `;
}

/**
 * Tickets old enough to have a receipt (`readyBefore`) and young enough that
 * Expo still holds it (`expiredBefore`), oldest first.
 */
export async function listDuePushTickets(readyBefore: Date, expiredBefore: Date, limit: number): Promise<PendingPushTicket[]> {
    const rows = parseRows(
        TicketRowSchema,
        await getSql()`
            SELECT ticket_id, uid, token FROM push_receipts
            WHERE created_at <= ${readyBefore} AND created_at > ${expiredBefore}
            ORDER BY created_at
            LIMIT ${limit}
        `,
    );
    return rows.map((r) => ({ ticketId: r.ticket_id, uid: r.uid, token: r.token }));
}

export async function deletePushTickets(ticketIds: string[]): Promise<void> {
    if (ticketIds.length === 0) return;
    await getSql()`DELETE FROM push_receipts WHERE ticket_id = ANY(${ticketIds}::text[])`;
}

/** Drop tickets whose receipt Expo no longer holds. Returns how many went. */
export async function deleteExpiredPushTickets(expiredBefore: Date): Promise<number> {
    const rows = parseRows(
        z.object({ ticket_id: z.string() }),
        await getSql()`
            DELETE FROM push_receipts WHERE created_at <= ${expiredBefore}
            RETURNING ticket_id
        `,
    );
    return rows.length;
}
