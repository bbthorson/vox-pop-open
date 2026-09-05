import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from 'shared/errors';
import type { ConnectorConfigRecord } from 'shared/types/records';
import { createPgHarness } from './testing/harness.js';

/**
 * `connector_configs`.
 *
 * Two things here are worth real tests rather than round-trip assertions:
 *
 *  - **The jsonb patch.** `updateConfig` has to distinguish "field absent" from
 *    "field explicitly null", which is the whole reason it is not a
 *    `COALESCE($n, column)`. `secretRef` is the field where getting it wrong is
 *    a live bug: clearing a secret reference and failing to clear it look
 *    identical to every other test.
 *  - **The jsonb round trip.** `status.updatedAt` is a `Date` going in and an
 *    ISO string coming out, because it lives inside a `jsonb` column.
 *    `TimestampSchema` accepts both, which is exactly why this needs asserting
 *    once rather than assuming.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { postgresConnectorConfigDependencies: deps } = await import('./connector-config-dependencies.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

const CREATED = new Date('2026-07-01T00:00:00.000Z');
const UPDATED = new Date('2026-07-02T00:00:00.000Z');

function mkRecord(overrides: Partial<ConnectorConfigRecord> = {}): ConnectorConfigRecord {
    return {
        connectorType: 'telephony',
        ownerId: 'u-1',
        settings: { phoneNumber: '+15550001111', tier: 'paid' },
        secretRef: 'projects/x/secrets/y',
        enabled: true,
        status: { state: 'active', detail: 'verified', data: { attempts: 2 }, updatedAt: UPDATED },
        createdAt: CREATED,
        updatedAt: UPDATED,
        ...overrides,
    };
}

describe('getConfig', () => {
    it('returns null when no config exists', async () => {
        expect(await deps.getConfig('u-1', 'telephony')).toBeNull();
    });

    it('returns null for a blank ownerId without querying', async () => {
        expect(await deps.getConfig('   ', 'telephony')).toBeNull();
    });

    it('round-trips the whole envelope, including the jsonb blobs', async () => {
        await deps.saveConfig(mkRecord());

        const read = await deps.getConfig('u-1', 'telephony');

        expect(read).toMatchObject({
            connectorType: 'telephony',
            ownerId: 'u-1',
            settings: { phoneNumber: '+15550001111', tier: 'paid' },
            secretRef: 'projects/x/secrets/y',
            enabled: true,
        });
        expect(read?.createdAt).toEqual(CREATED);
        expect(read?.updatedAt).toEqual(UPDATED);
        // Went in as a Date, came back through jsonb as an ISO string, and
        // `TimestampSchema` normalised it back to a Date.
        expect(read?.status.updatedAt).toEqual(UPDATED);
        expect(read?.status.data).toEqual({ attempts: 2 });
    });

    /**
     * Same tolerance as the Firebase binding: a present-but-invalid row reads as
     * "no config" rather than throwing, so schema drift degrades to a 404
     * instead of a 500 — with a log line, because otherwise it is
     * indistinguishable from having no config at all.
     */
    it('reads a row that fails the schema as absent', async () => {
        await harness.db.query(
            `INSERT INTO connector_configs
                (owner_id, connector_type, settings, enabled, status, created_at, updated_at)
             VALUES ('u-1', 'not-a-known-connector', '{}'::jsonb, true, '{"state":"active"}'::jsonb, now(), now())`,
        );

        expect(
            await deps.getConfig('u-1', 'not-a-known-connector' as 'telephony'),
        ).toBeNull();
    });

    it('does not return another owner config', async () => {
        // Distinct routing numbers: migration 0007 made those unique per
        // telephony row, and this fixture exists to prove owner scoping, not
        // to test that.
        await deps.saveConfig(
            mkRecord({
                ownerId: 'u-2',
                settings: { phoneNumber: '+15550002222', tier: 'paid', voxpopNumber: '+15557772222' },
            }),
        );
        expect(await deps.getConfig('u-1', 'telephony')).toBeNull();
    });
});

describe('saveConfig', () => {
    it('is idempotent — a second save replaces rather than conflicts', async () => {
        await deps.saveConfig(mkRecord());
        await deps.saveConfig(mkRecord({ enabled: false, settings: { tier: 'free' } }));

        const read = await deps.getConfig('u-1', 'telephony');
        expect(read?.enabled).toBe(false);
        expect(read?.settings).toEqual({ tier: 'free' });
    });

    it('stores a null secretRef', async () => {
        await deps.saveConfig(mkRecord({ secretRef: null }));
        expect((await deps.getConfig('u-1', 'telephony'))?.secretRef).toBeNull();
    });
});

describe('updateConfig', () => {
    beforeEach(async () => {
        await deps.saveConfig(mkRecord());
    });

    it('does nothing for an empty patch', async () => {
        await deps.updateConfig('u-1', 'telephony', {});
        expect((await deps.getConfig('u-1', 'telephony'))?.enabled).toBe(true);
    });

    it('patches one field and leaves the rest alone', async () => {
        await deps.updateConfig('u-1', 'telephony', { enabled: false });

        const read = await deps.getConfig('u-1', 'telephony');
        expect(read?.enabled).toBe(false);
        expect(read?.settings).toEqual({ phoneNumber: '+15550001111', tier: 'paid' });
        expect(read?.secretRef).toBe('projects/x/secrets/y');
        expect(read?.status.state).toBe('active');
    });

    /**
     * The distinction `COALESCE` cannot make. An absent `secretRef` must keep
     * the stored one; an explicit `null` must clear it. Both are legitimate
     * requests and they must not be the same request.
     */
    it('leaves secretRef alone when the patch omits it', async () => {
        await deps.updateConfig('u-1', 'telephony', { enabled: false });
        expect((await deps.getConfig('u-1', 'telephony'))?.secretRef).toBe('projects/x/secrets/y');
    });

    it('clears secretRef when the patch sets it to null', async () => {
        await deps.updateConfig('u-1', 'telephony', { secretRef: null });
        expect((await deps.getConfig('u-1', 'telephony'))?.secretRef).toBeNull();
    });

    it('replaces settings wholesale — the service does the shallow merge above this layer', async () => {
        await deps.updateConfig('u-1', 'telephony', { settings: { tier: 'free' } });
        expect((await deps.getConfig('u-1', 'telephony'))?.settings).toEqual({ tier: 'free' });
    });

    it('patches the status blob and the updatedAt stamp together', async () => {
        const later = new Date('2026-08-01T00:00:00.000Z');
        await deps.updateConfig('u-1', 'telephony', {
            status: { state: 'error', detail: 'lookup failed', updatedAt: later },
            updatedAt: later,
        });

        const read = await deps.getConfig('u-1', 'telephony');
        expect(read?.status.state).toBe('error');
        expect(read?.status.detail).toBe('lookup failed');
        expect(read?.updatedAt).toEqual(later);
        // Immutable by omission from the SET list, not by convention.
        expect(read?.createdAt).toEqual(CREATED);
    });

    it('does not patch another owner row', async () => {
        // Distinct routing numbers: migration 0007 made those unique per
        // telephony row, and this fixture exists to prove owner scoping, not
        // to test that.
        await deps.saveConfig(
            mkRecord({
                ownerId: 'u-2',
                settings: { phoneNumber: '+15550002222', tier: 'paid', voxpopNumber: '+15557772222' },
            }),
        );

        await deps.updateConfig('u-1', 'telephony', { enabled: false });

        expect((await deps.getConfig('u-2', 'telephony'))?.enabled).toBe(true);
    });
});

/**
 * Migration 0007 — one phone number, one account.
 *
 * `settings ->> 'phoneNumber'` is what `GET /call-forwarding/by-phone` resolves
 * an inbound SIP call against, and 0002 indexed it without uniqueness. Two
 * accounts claiming one number was therefore a state the storage layer accepted
 * and `LIMIT 1` silently resolved — whoever the planner returned first got the
 * calls.
 */
describe('telephony routing uniqueness', () => {
    it('refuses a second account claiming the same forwarded number', async () => {
        await deps.saveConfig(mkRecord({ ownerId: 'u-1' }));

        await expect(
            deps.saveConfig(mkRecord({ ownerId: 'u-2' })),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it('lets one account re-save its own number', async () => {
        // The upsert path: a repeated setup for the same owner is an update of
        // one row, not a second claim on the number.
        await deps.saveConfig(mkRecord());
        await expect(deps.saveConfig(mkRecord({ enabled: false }))).resolves.toBeUndefined();
    });

    it('lets every free-tier account share the one shared VoxPop number', async () => {
        // `voxpopNumber` is unique only for `tier: 'paid'`. On the free tier it
        // is the single shared TWILIO_PHONE_NUMBER, so a blanket unique index
        // would have rejected the second free setup outright.
        const shared = { voxpopNumber: '+15558880000', tier: 'free' };
        await deps.saveConfig(
            mkRecord({ ownerId: 'u-1', settings: { phoneNumber: '+15550001111', ...shared } }),
        );
        await expect(
            deps.saveConfig(
                mkRecord({ ownerId: 'u-2', settings: { phoneNumber: '+15550002222', ...shared } }),
            ),
        ).resolves.toBeUndefined();
    });

    it('refuses two paid accounts claiming one dedicated number', async () => {
        const dedicated = { voxpopNumber: '+15557771111', tier: 'paid' };
        await deps.saveConfig(
            mkRecord({ ownerId: 'u-1', settings: { phoneNumber: '+15550001111', ...dedicated } }),
        );
        await expect(
            deps.saveConfig(
                mkRecord({ ownerId: 'u-2', settings: { phoneNumber: '+15550002222', ...dedicated } }),
            ),
        ).rejects.toBeInstanceOf(ConflictError);
    });

    it('does not collide two configs that have no number yet', async () => {
        // `settings ->> 'key'` is NULL for a row without the key, and Postgres
        // treats NULLs as distinct in a unique index.
        await deps.saveConfig(mkRecord({ ownerId: 'u-1', settings: {} }));
        await expect(
            deps.saveConfig(mkRecord({ ownerId: 'u-2', settings: {} })),
        ).resolves.toBeUndefined();
    });
});

describe('deleteConfig', () => {
    it('deletes the config', async () => {
        await deps.saveConfig(mkRecord());
        await deps.deleteConfig('u-1', 'telephony');
        expect(await deps.getConfig('u-1', 'telephony')).toBeNull();
    });

    it('is a no-op when there is nothing to delete', async () => {
        await expect(deps.deleteConfig('u-1', 'telephony')).resolves.toBeUndefined();
    });

    it('does not delete another owner config', async () => {
        await deps.saveConfig(mkRecord());
        // Distinct routing numbers: migration 0007 made those unique per
        // telephony row, and this fixture exists to prove owner scoping, not
        // to test that.
        await deps.saveConfig(
            mkRecord({
                ownerId: 'u-2',
                settings: { phoneNumber: '+15550002222', tier: 'paid', voxpopNumber: '+15557772222' },
            }),
        );

        await deps.deleteConfig('u-1', 'telephony');

        expect(await deps.getConfig('u-2', 'telephony')).not.toBeNull();
    });
});
