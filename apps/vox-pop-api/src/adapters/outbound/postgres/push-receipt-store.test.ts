import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `push_receipts` against a real Postgres — verifies idempotent ticket inserts,
 * the `readyBefore`/`expiredBefore` polling window, oldest-first ordering +
 * limit, targeted deletes, and expired-ticket cleanup.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    recordPushTickets,
    listDuePushTickets,
    deletePushTickets,
    deleteExpiredPushTickets,
} = await import('./push-receipt-store.js');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function setCreatedAt(ticketId: string, createdAt: Date): Promise<void> {
    await harness.db.query('UPDATE push_receipts SET created_at = $1 WHERE ticket_id = $2', [
        createdAt,
        ticketId,
    ]);
}

describe('recordPushTickets', () => {
    it('records multiple tickets for a user and is a no-op for an empty batch', async () => {
        await recordPushTickets('u-1', []);
        await recordPushTickets('u-1', [
            { ticketId: 't-1', token: 'ExponentPushToken[a]' },
            { ticketId: 't-2', token: 'ExponentPushToken[b]' },
        ]);

        const due = await listDuePushTickets(new Date(Date.now() + 60_000), new Date(0), 10);
        expect(due).toEqual([
            { ticketId: 't-1', uid: 'u-1', token: 'ExponentPushToken[a]' },
            { ticketId: 't-2', uid: 'u-1', token: 'ExponentPushToken[b]' },
        ]);
    });

    it('is idempotent per ticket id (ON CONFLICT DO NOTHING)', async () => {
        await recordPushTickets('u-1', [{ ticketId: 't-dup', token: 'ExponentPushToken[first]' }]);
        await recordPushTickets('u-2', [{ ticketId: 't-dup', token: 'ExponentPushToken[second]' }]);

        const due = await listDuePushTickets(new Date(Date.now() + 60_000), new Date(0), 10);
        expect(due).toEqual([{ ticketId: 't-dup', uid: 'u-1', token: 'ExponentPushToken[first]' }]);
    });
});

describe('listDuePushTickets', () => {
    it('returns only tickets inside (expiredBefore, readyBefore], oldest first, respecting limit', async () => {
        const t0 = new Date('2026-11-23T10:00:00.000Z');
        const expired = new Date('2026-11-23T10:00:00.000Z');
        const dueOld = new Date('2026-11-23T11:00:00.000Z');
        const dueMid = new Date('2026-11-23T11:30:00.000Z');
        const dueEdge = new Date('2026-11-23T12:00:00.000Z');
        const tooFresh = new Date('2026-11-23T12:00:01.000Z');

        await recordPushTickets('u-1', [
            { ticketId: 't-expired', token: 'ExponentPushToken[exp]' },
            { ticketId: 't-mid', token: 'ExponentPushToken[mid]' },
            { ticketId: 't-old', token: 'ExponentPushToken[old]' },
            { ticketId: 't-edge', token: 'ExponentPushToken[edge]' },
            { ticketId: 't-fresh', token: 'ExponentPushToken[fresh]' },
        ]);

        await setCreatedAt('t-expired', expired);
        await setCreatedAt('t-old', dueOld);
        await setCreatedAt('t-mid', dueMid);
        await setCreatedAt('t-edge', dueEdge);
        await setCreatedAt('t-fresh', tooFresh);

        const firstTwo = await listDuePushTickets(dueEdge, t0, 2);
        expect(firstTwo.map((t) => t.ticketId)).toEqual(['t-old', 't-mid']);

        const allDue = await listDuePushTickets(dueEdge, t0, 10);
        expect(allDue.map((t) => t.ticketId)).toEqual(['t-old', 't-mid', 't-edge']);
    });
});

describe('deletePushTickets', () => {
    it('deletes only the specified tickets and ignores empty or unknown ids', async () => {
        await recordPushTickets('u-1', [
            { ticketId: 't-1', token: 'ExponentPushToken[1]' },
            { ticketId: 't-2', token: 'ExponentPushToken[2]' },
            { ticketId: 't-3', token: 'ExponentPushToken[3]' },
        ]);

        await deletePushTickets([]);
        await deletePushTickets(['t-1', 't-3', 't-missing']);

        const remaining = await listDuePushTickets(new Date(Date.now() + 60_000), new Date(0), 10);
        expect(remaining.map((t) => t.ticketId)).toEqual(['t-2']);
    });
});

describe('deleteExpiredPushTickets', () => {
    it('deletes tickets at or before expiredBefore and returns the deleted count', async () => {
        const cutoff = new Date('2026-11-23T12:00:00.000Z');
        await recordPushTickets('u-1', [
            { ticketId: 't-old', token: 'ExponentPushToken[old]' },
            { ticketId: 't-cutoff', token: 'ExponentPushToken[cutoff]' },
            { ticketId: 't-keep', token: 'ExponentPushToken[keep]' },
        ]);

        await setCreatedAt('t-old', new Date('2026-11-23T11:00:00.000Z'));
        await setCreatedAt('t-cutoff', cutoff);
        await setCreatedAt('t-keep', new Date('2026-11-23T12:00:01.000Z'));

        const deleted = await deleteExpiredPushTickets(cutoff);
        expect(deleted).toBe(2);

        const remaining = await listDuePushTickets(new Date('2026-11-23T13:00:00.000Z'), new Date(0), 10);
        expect(remaining.map((t) => t.ticketId)).toEqual(['t-keep']);
    });
});
