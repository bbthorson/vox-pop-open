import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from '../adapters/outbound/postgres/testing/harness.js';

/**
 * The Expo receipt sweep, against a real `push_receipts` / `push_tokens`.
 * Only the Expo receipts endpoint is stubbed.
 *
 * What matters: a `DeviceNotRegistered` receipt prunes that device and nothing
 * else; a ticket Expo answered for is forgotten whatever the answer; a ticket
 * with no receipt yet is kept for the next pass; and one past Expo's 24 hours
 * is dropped without asking.
 */

const harness = await createPgHarness();
vi.mock('../lib/neon.js', () => harness.neonModule());
vi.mock('./neon.js', () => harness.neonModule());

const { runPushReceiptSweep } = await import('./push-receipt-sweep.js');
const { recordPushTickets } = await import('../adapters/outbound/postgres/push-receipt-store.js');
const { registerPushDevice, listPushDevices } = await import('../adapters/outbound/postgres/push-token-store.js');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

const token = (n: string) => `ExponentPushToken[${n}]`;
const minutesAgo = (now: Date, m: number) => new Date(now.getTime() - m * 60_000);

/** Backdate a ticket, since `created_at` defaults to now(). */
async function age(ticketId: string, createdAt: Date) {
    await harness.db.query('UPDATE push_receipts SET created_at = $1 WHERE ticket_id = $2', [createdAt, ticketId]);
}

async function remainingTickets(): Promise<string[]> {
    const { rows } = await harness.db.query<{ ticket_id: string }>('SELECT ticket_id FROM push_receipts ORDER BY ticket_id');
    return rows.map((r) => r.ticket_id);
}

function stubReceipts(data: Record<string, unknown>) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ data })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

describe('runPushReceiptSweep', () => {
    it('prunes a device whose receipt says DeviceNotRegistered, and forgets every answered ticket', async () => {
        const now = new Date();
        await registerPushDevice('u-1', { kind: 'expo', token: token('dead') });
        await registerPushDevice('u-1', { kind: 'expo', token: token('live') });
        await recordPushTickets('u-1', [
            { ticketId: 't-dead', token: token('dead') },
            { ticketId: 't-live', token: token('live') },
        ]);
        await age('t-dead', minutesAgo(now, 30));
        await age('t-live', minutesAgo(now, 30));
        stubReceipts({
            't-dead': { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
            't-live': { status: 'ok' },
        });

        const result = await runPushReceiptSweep(now);

        expect(result).toEqual({ checked: 2, pruned: 1, expired: 0 });
        expect(await listPushDevices('u-1')).toEqual([{ kind: 'expo', token: token('live') }]);
        expect(await remainingTickets()).toEqual([]);
    });

    it('does not prune on any other receipt error', async () => {
        const now = new Date();
        await registerPushDevice('u-1', { kind: 'expo', token: token('a') });
        await recordPushTickets('u-1', [{ ticketId: 't-a', token: token('a') }]);
        await age('t-a', minutesAgo(now, 30));
        stubReceipts({ 't-a': { status: 'error', message: 'slow down', details: { error: 'MessageRateExceeded' } } });

        expect(await runPushReceiptSweep(now)).toEqual({ checked: 1, pruned: 0, expired: 0 });
        expect(await listPushDevices('u-1')).toHaveLength(1);
    });

    it('keeps a ticket Expo has no receipt for yet, and does not ask about one sent minutes ago', async () => {
        const now = new Date();
        await recordPushTickets('u-1', [
            { ticketId: 't-waiting', token: token('a') },
            { ticketId: 't-fresh', token: token('b') },
        ]);
        await age('t-waiting', minutesAgo(now, 30));
        await age('t-fresh', minutesAgo(now, 5));
        const fetchMock = stubReceipts({});

        expect(await runPushReceiptSweep(now)).toEqual({ checked: 0, pruned: 0, expired: 0 });
        expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ ids: ['t-waiting'] });
        expect(await remainingTickets()).toEqual(['t-fresh', 't-waiting']);
    });

    it('drops tickets older than Expo keeps receipts, without asking about them', async () => {
        const now = new Date();
        await recordPushTickets('u-2', [{ ticketId: 't-old', token: token('a') }]);
        await age('t-old', minutesAgo(now, 25 * 60));
        const fetchMock = stubReceipts({});

        expect(await runPushReceiptSweep(now)).toEqual({ checked: 0, pruned: 0, expired: 1 });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(await remainingTickets()).toEqual([]);
    });

    it('keeps the tickets when Expo cannot be reached', async () => {
        const now = new Date();
        await recordPushTickets('u-1', [{ ticketId: 't-a', token: token('a') }]);
        await age('t-a', minutesAgo(now, 30));
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 502 })));

        await expect(runPushReceiptSweep(now)).rejects.toThrow('502');
        expect(await remainingTickets()).toEqual(['t-a']);
    });

    it('records a ticket once, however often it is recorded', async () => {
        await recordPushTickets('u-1', [{ ticketId: 't-a', token: token('a') }]);
        await recordPushTickets('u-1', [{ ticketId: 't-a', token: token('a') }]);
        expect(await remainingTickets()).toEqual(['t-a']);
    });
});
