import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `admin_audit` against a real Postgres — see `testing/harness.ts` for why
 * these are not mocked-SQL tests.
 *
 * The property worth testing is the one the migration's trigger enforces:
 * **append-only, with exactly one exception** — a NULL `result` may be filled
 * once. That is what lets the console write the row before an action and its
 * outcome after, without opening a path to rewrite history.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { beginAdminAudit, completeAdminAudit, listAdminAudit } = await import(
    './admin-audit-store.js'
);

beforeEach(() => harness.reset());
afterAll(() => harness.close());

const entry = {
    actorDid: 'did:plc:admin',
    action: 'ops.sweep',
    targetType: 'system' as const,
    targetId: 'enrichment-sweep',
    reason: 'draining the backlog',
    requestId: 'req-1',
    params: { limit: 10 },
};

describe('beginAdminAudit / completeAdminAudit', () => {
    it('writes a row with a null result, then fills it once', async () => {
        const id = await beginAdminAudit(entry);

        let page = await listAdminAudit({ limit: 10 });
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
            id,
            actorDid: 'did:plc:admin',
            action: 'ops.sweep',
            params: { limit: 10 },
            result: null,
        });

        await completeAdminAudit(id, { scored: 3 });
        page = await listAdminAudit({ limit: 10 });
        expect(page.items[0]!.result).toEqual({ scored: 3 });
    });

    it('refuses to overwrite a result that is already set', async () => {
        const id = await beginAdminAudit(entry);
        await completeAdminAudit(id, { scored: 3 });
        await expect(completeAdminAudit(id, { scored: 99 })).rejects.toThrow(/append-only/);
    });

    it('refuses any edit to the other columns', async () => {
        const id = await beginAdminAudit(entry);
        await expect(
            harness.db.query(
                `UPDATE admin_audit SET reason = 'rewritten', result = '{}'::jsonb WHERE id = $1`,
                [id],
            ),
        ).rejects.toThrow(/append-only/);
    });

    it('refuses deletes', async () => {
        const id = await beginAdminAudit(entry);
        await expect(
            harness.db.query('DELETE FROM admin_audit WHERE id = $1', [id]),
        ).rejects.toThrow(/append-only/);
    });

    it('rejects an empty reason at the database, not just in the route', async () => {
        await expect(beginAdminAudit({ ...entry, reason: '' })).rejects.toThrow();
    });
});

describe('listAdminAudit', () => {
    it('pages newest first with a keyset cursor', async () => {
        for (let i = 0; i < 5; i++) {
            await beginAdminAudit({ ...entry, requestId: `req-${i}` });
        }

        const first = await listAdminAudit({ limit: 2 });
        expect(first.items.map((e) => e.requestId)).toEqual(['req-4', 'req-3']);
        expect(first.nextCursor).not.toBeNull();

        const second = await listAdminAudit({ cursor: first.nextCursor, limit: 2 });
        expect(second.items.map((e) => e.requestId)).toEqual(['req-2', 'req-1']);

        const third = await listAdminAudit({ cursor: second.nextCursor, limit: 2 });
        expect(third.items.map((e) => e.requestId)).toEqual(['req-0']);
        expect(third.nextCursor).toBeNull();
    });
});
