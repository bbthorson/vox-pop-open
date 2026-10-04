import { describe, it, expect } from 'vitest';
import {
    ACCOUNT_SCOPED_TABLES,
    LOCAL_DATA_OWNER_KEY,
    claimLocalData,
    type SyncExecutor,
} from './account-scope';
import { MIGRATIONS } from './schema';

/**
 * A fake that records statements and holds the owner marker, which is all
 * `claimLocalData` reads. Deleted tables are recorded so the tests can say
 * which ones were emptied.
 */
function fakeDb(owner?: string, failOn?: string) {
    const flags = new Map<string, string>();
    if (owner !== undefined) flags.set(LOCAL_DATA_OWNER_KEY, owner);
    const deleted: string[] = [];
    const statements: string[] = [];
    const db: SyncExecutor = {
        executeSync(sql, params = []) {
            statements.push(sql);
            if (failOn && sql.includes(failOn)) throw new Error(`boom: ${failOn}`);
            if (sql.startsWith('SELECT value FROM app_flags')) {
                const v = flags.get(params[0] as string);
                return { rows: v === undefined ? [] : [{ value: v }] };
            }
            if (sql.startsWith('DELETE FROM ')) deleted.push(sql.slice('DELETE FROM '.length));
            if (sql.includes('INSERT INTO app_flags')) flags.set(params[0] as string, params[1] as string);
            return { rows: [] };
        },
    };
    return { db, flags, deleted, statements };
}

describe('claimLocalData', () => {
    it('leaves the data alone when the same account signs back in', () => {
        const { db, deleted, statements } = fakeDb('uid-a');
        expect(claimLocalData(db, 'uid-a')).toBe('unchanged');
        expect(deleted).toEqual([]);
        expect(statements).toHaveLength(1); // the read, nothing else
    });

    it('empties every per-account table when a different account signs in', () => {
        const { db, deleted, flags } = fakeDb('dev-test-user-001');
        expect(claimLocalData(db, 'did:plc:someone-else')).toBe('wiped');
        expect(deleted).toEqual([...ACCOUNT_SCOPED_TABLES]);
        expect(flags.get(LOCAL_DATA_OWNER_KEY)).toBe('did:plc:someone-else');
    });

    it('empties the outbox first, so a queued write never crosses accounts', () => {
        const { db, deleted } = fakeDb('uid-a');
        claimLocalData(db, 'uid-b');
        expect(deleted[0]).toBe('outbox');
    });

    it('adopts an install that predates the owner marker instead of wiping it', () => {
        const { db, deleted, flags } = fakeDb();
        expect(claimLocalData(db, 'uid-a')).toBe('adopted');
        expect(deleted).toEqual([]);
        expect(flags.get(LOCAL_DATA_OWNER_KEY)).toBe('uid-a');
    });

    it('rolls back and keeps the old owner when the wipe fails', () => {
        const { db, flags, statements } = fakeDb('uid-a', 'DELETE FROM contacts');
        expect(() => claimLocalData(db, 'uid-b')).toThrow('boom');
        expect(statements).toContain('ROLLBACK');
        expect(flags.get(LOCAL_DATA_OWNER_KEY)).toBe('uid-a');
    });
});

describe('ACCOUNT_SCOPED_TABLES', () => {
    it('covers every table the migrations create, except app_flags', () => {
        // A new table added to schema.ts without being added here would survive
        // an account switch and leak — exactly the bug this module fixes.
        const created = MIGRATIONS.flatMap((m) => m.statements)
            .map((sql) => /CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS (\w+)/.exec(sql)?.[1])
            .filter((name): name is string => !!name && name !== 'app_flags');
        expect([...ACCOUNT_SCOPED_TABLES].sort()).toEqual([...new Set(created)].sort());
    });
});
