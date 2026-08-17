import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreeningRuleRecord } from 'shared/types/records';
import { createPgHarness } from './testing/harness.js';

/**
 * `screening_rules`.
 *
 * The theme is **owner scoping**. Firestore got it free from the document path
 * (`users/{uid}/private_data/screening/rules/{ruleId}`); here it is an
 * `owner_id` predicate that has to be written on every method, and `id` being
 * the primary key makes it look redundant on `getRule` and `deleteRule`. It is
 * not — without it, a guessed id reads or deletes anyone's rule. Half the tests
 * below exist to make removing that predicate fail.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { postgresScreeningDependencies: deps } = await import('./screening-dependencies.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

function mkRule(overrides: Partial<ScreeningRuleRecord> = {}): ScreeningRuleRecord {
    return {
        id: 'rule-1',
        ownerId: 'u-1',
        e164: '+15550001111',
        label: 'Mom',
        action: 'allow',
        source: 'manual',
        expiresAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        ...overrides,
    };
}

describe('createRule / getRule', () => {
    it('round-trips a rule', async () => {
        await deps.createRule('u-1', mkRule());

        expect(await deps.getRule('u-1', 'rule-1')).toEqual({
            id: 'rule-1',
            ownerId: 'u-1',
            e164: '+15550001111',
            label: 'Mom',
            action: 'allow',
            source: 'manual',
            expiresAt: null,
            createdAt: new Date('2026-07-01T00:00:00.000Z'),
        });
    });

    it('round-trips an expiring rule', async () => {
        const expires = new Date('2026-09-01T12:00:00.000Z');
        await deps.createRule('u-1', mkRule({ expiresAt: expires }));
        expect((await deps.getRule('u-1', 'rule-1'))?.expiresAt).toEqual(expires);
    });

    it('stores a null label', async () => {
        await deps.createRule('u-1', mkRule({ label: null }));
        expect((await deps.getRule('u-1', 'rule-1'))?.label).toBeNull();
    });

    it('returns null for an unknown id', async () => {
        expect(await deps.getRule('u-1', 'nope')).toBeNull();
    });

    it('will not read another user rule, even with the exact id', async () => {
        await deps.createRule('u-2', mkRule({ ownerId: 'u-2' }));
        expect(await deps.getRule('u-1', 'rule-1')).toBeNull();
    });

    /**
     * `owner_id` comes from the `uid` argument, which is what the Firestore path
     * did. A record whose `ownerId` disagreed with the caller must not be able
     * to file a rule into someone else's allowlist.
     */
    it('files the rule under the caller uid, not the record ownerId', async () => {
        await deps.createRule('u-1', mkRule({ ownerId: 'someone-else' }));

        expect(await deps.getRule('someone-else', 'rule-1')).toBeNull();
        expect((await deps.getRule('u-1', 'rule-1'))?.ownerId).toBe('u-1');
    });
});

describe('listRules', () => {
    it('is empty for a user with no rules', async () => {
        expect(await deps.listRules('u-1')).toEqual([]);
    });

    it('returns [] for a blank uid without querying', async () => {
        expect(await deps.listRules('   ')).toEqual([]);
    });

    it('returns the user rules newest-first', async () => {
        await deps.createRule('u-1', mkRule({ id: 'old', createdAt: new Date('2026-01-01T00:00:00Z') }));
        await deps.createRule('u-1', mkRule({ id: 'new', createdAt: new Date('2026-06-01T00:00:00Z') }));
        await deps.createRule('u-1', mkRule({ id: 'mid', createdAt: new Date('2026-03-01T00:00:00Z') }));

        expect((await deps.listRules('u-1')).map((r) => r.id)).toEqual(['new', 'mid', 'old']);
    });

    it('does not include another user rules', async () => {
        await deps.createRule('u-1', mkRule({ id: 'mine' }));
        await deps.createRule('u-2', mkRule({ id: 'theirs', ownerId: 'u-2' }));

        expect((await deps.listRules('u-1')).map((r) => r.id)).toEqual(['mine']);
    });

    /**
     * One corrupt row must not take out the whole list — same tolerance the
     * Firebase binding had, and the reason `parseRuleRow` returns null rather
     * than throwing. `action` is written directly here because the adapter would
     * never produce it: the schema is the only thing standing between a bad row
     * and the caller.
     */
    it('skips a row that fails the schema instead of throwing', async () => {
        await deps.createRule('u-1', mkRule({ id: 'good' }));
        await harness.db.query(
            `INSERT INTO screening_rules (id, owner_id, e164, action, source, created_at)
             VALUES ('bad', 'u-1', 'not-a-phone-number', 'allow', 'manual', now())`,
        );

        expect((await deps.listRules('u-1')).map((r) => r.id)).toEqual(['good']);
    });
});

describe('updateRule', () => {
    beforeEach(async () => {
        await deps.createRule('u-1', mkRule({ expiresAt: new Date('2026-09-01T00:00:00Z') }));
    });

    it('does nothing for an empty patch', async () => {
        await deps.updateRule('u-1', 'rule-1', {});
        expect((await deps.getRule('u-1', 'rule-1'))?.label).toBe('Mom');
    });

    it('patches one field and leaves the rest alone', async () => {
        await deps.updateRule('u-1', 'rule-1', { action: 'screen' });

        const read = await deps.getRule('u-1', 'rule-1');
        expect(read?.action).toBe('screen');
        expect(read?.label).toBe('Mom');
        expect(read?.e164).toBe('+15550001111');
        expect(read?.expiresAt).toEqual(new Date('2026-09-01T00:00:00Z'));
    });

    /** Absent vs. explicitly-null, the reason for the jsonb patch. */
    it('clears the label when the patch sets it to null', async () => {
        await deps.updateRule('u-1', 'rule-1', { label: null });
        expect((await deps.getRule('u-1', 'rule-1'))?.label).toBeNull();
    });

    it('makes a time-boxed rule permanent when expiresAt is set to null', async () => {
        await deps.updateRule('u-1', 'rule-1', { expiresAt: null });
        expect((await deps.getRule('u-1', 'rule-1'))?.expiresAt).toBeNull();
    });

    it('sets a new expiry', async () => {
        const later = new Date('2027-01-01T00:00:00.000Z');
        await deps.updateRule('u-1', 'rule-1', { expiresAt: later });
        expect((await deps.getRule('u-1', 'rule-1'))?.expiresAt).toEqual(later);
    });

    /** `id`, `ownerId`, `source` and `createdAt` are immutable by omission. */
    it('ignores a patch that names an immutable field', async () => {
        await deps.updateRule('u-1', 'rule-1', {
            source: 'callback',
            createdAt: new Date('2020-01-01T00:00:00Z'),
        });

        const read = await deps.getRule('u-1', 'rule-1');
        expect(read?.source).toBe('manual');
        expect(read?.createdAt).toEqual(new Date('2026-07-01T00:00:00.000Z'));
    });

    it('will not patch another user rule', async () => {
        await deps.updateRule('u-2', 'rule-1', { action: 'screen' });
        expect((await deps.getRule('u-1', 'rule-1'))?.action).toBe('allow');
    });
});

describe('deleteRule', () => {
    it('deletes the rule', async () => {
        await deps.createRule('u-1', mkRule());
        await deps.deleteRule('u-1', 'rule-1');
        expect(await deps.getRule('u-1', 'rule-1')).toBeNull();
    });

    it('is a no-op for an absent rule', async () => {
        await expect(deps.deleteRule('u-1', 'nope')).resolves.toBeUndefined();
    });

    it('will not delete another user rule', async () => {
        await deps.createRule('u-1', mkRule());

        await deps.deleteRule('u-2', 'rule-1');

        expect(await deps.getRule('u-1', 'rule-1')).not.toBeNull();
    });
});

describe('newId', () => {
    it('mints distinct ids', () => {
        expect(deps.newId()).not.toBe(deps.newId());
    });

    /**
     * The column is `text`, not `uuid` — Firestore-minted ids stay valid, so the
     * backfill does not have to re-key. This asserts the column tolerates both.
     */
    it('accepts a legacy Firestore-style id alongside a UUID', async () => {
        await deps.createRule('u-1', mkRule({ id: 'aBcD1234eFgH5678iJkL' }));
        await deps.createRule('u-1', mkRule({ id: deps.newId() }));

        expect(await deps.listRules('u-1')).toHaveLength(2);
    });
});
