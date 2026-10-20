import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The call-forwarding reverse-index lookups.
 *
 * This adapter owns no table — it reads Wave 1's `connector_configs`, which is
 * why the fixtures below insert connector config rows rather than anything of
 * its own. See the binding's header for the ownership finding.
 *
 * Every predicate gets a negative test. These two queries decide where an
 * inbound phone call is routed, and each predicate is the difference between
 * answering as the right creator and answering as someone else: dropping the
 * verification check would route calls using an unverified number somebody
 * merely typed in.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresCallForwardingDependencies: deps } = await import('./call-forwarding-dependencies.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1');
});
afterAll(() => harness.close());

/** Insert a connector config row — the store this adapter reads but never writes. */
async function seedConfig(input: {
    ownerId: string;
    connectorType?: string;
    settings: Record<string, unknown>;
    enabled?: boolean;
    verificationStatus?: string;
}): Promise<void> {
    await harness.db.query(
        `INSERT INTO connector_configs
             (owner_id, connector_type, settings, enabled, status, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, now(), now())`,
        [
            input.ownerId,
            input.connectorType ?? 'telephony',
            JSON.stringify(input.settings),
            input.enabled ?? true,
            JSON.stringify({
                state: 'active',
                data: { verificationStatus: input.verificationStatus ?? 'verified' },
            }),
        ],
    );
}

describe('findUidByPhoneNumber', () => {
    it('returns null for a blank number without querying', async () => {
        expect(await deps.findUidByPhoneNumber('   ')).toBeNull();
    });

    it('finds the owner of a verified, enabled telephony config', async () => {
        await seedConfig({ ownerId: 'u-1', settings: { phoneNumber: '+15550001111' } });
        expect(await deps.findUidByPhoneNumber('+15550001111')).toBe('u-1');
    });

    it('returns null when no config has that number', async () => {
        await seedConfig({ ownerId: 'u-1', settings: { phoneNumber: '+15550001111' } });
        expect(await deps.findUidByPhoneNumber('+15559999999')).toBeNull();
    });

    it('ignores an unverified config', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { phoneNumber: '+15550001111' },
            verificationStatus: 'pending',
        });
        expect(await deps.findUidByPhoneNumber('+15550001111')).toBeNull();
    });

    it('ignores a disabled config', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { phoneNumber: '+15550001111' },
            enabled: false,
        });
        expect(await deps.findUidByPhoneNumber('+15550001111')).toBeNull();
    });

    it('ignores a non-telephony connector that happens to carry the same setting', async () => {
        // Firestore could not scope this structurally: `collectionGroup('items')`
        // matched every `items` subcollection in the database, and only the
        // connectorType predicate kept unrelated documents out. Here the FROM
        // clause does the scoping and the predicate is belt-and-braces.
        await seedConfig({
            ownerId: 'u-1',
            connectorType: 'webhook',
            settings: { phoneNumber: '+15550001111' },
        });
        expect(await deps.findUidByPhoneNumber('+15550001111')).toBeNull();
    });
});

describe('findUidByDedicatedNumber', () => {
    it('returns null for a blank number without querying', async () => {
        expect(await deps.findUidByDedicatedNumber('   ')).toBeNull();
    });

    it('finds the owner of a verified paid-tier dedicated number', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', tier: 'paid' },
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBe('u-1');
    });

    it('finds a dedicated number written after the rename (numberKind only)', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', numberKind: 'dedicated' },
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBe('u-1');
    });

    it('ignores a shared-number config (numberKind only)', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', numberKind: 'shared' },
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBeNull();
    });

    it('ignores a free-tier config', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', tier: 'free' },
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBeNull();
    });

    it('ignores an unverified config', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', tier: 'paid' },
            verificationStatus: 'pending',
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBeNull();
    });

    it('still answers for a DISABLED paid-tier number', async () => {
        // Deliberate, and inherited from the Firestore binding: Twilio is still
        // routing calls to a dedicated number even when the user has forwarding
        // switched off, so the IVR should answer "you've reached <user>" rather
        // than fall through to a 404. A test exists because the asymmetry with
        // `findUidByPhoneNumber` above looks like an oversight otherwise.
        await seedConfig({
            ownerId: 'u-1',
            settings: { voxpopNumber: '+15550002222', tier: 'paid' },
            enabled: false,
        });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBe('u-1');
    });

    it('does not match a phone number against the dedicated-number field', async () => {
        await seedConfig({
            ownerId: 'u-1',
            settings: { phoneNumber: '+15550001111', voxpopNumber: '+15550002222', tier: 'paid' },
        });
        expect(await deps.findUidByDedicatedNumber('+15550001111')).toBeNull();
    });
});

// partner-readiness § 0.4: a deactivated account has no live connections, so
// neither of its numbers routes a call to it any more. The config itself is
// untouched, which is what lets an operator restore the account with its
// routing intact.
describe('a deactivated owner', () => {
    beforeEach(async () => {
        await harness.db.query("UPDATE users SET status = 'deactivated' WHERE uid = 'u-1'");
    });

    it('is not found by forwarded phone number', async () => {
        await seedConfig({ ownerId: 'u-1', settings: { phoneNumber: '+15550001111' } });
        expect(await deps.findUidByPhoneNumber('+15550001111')).toBeNull();
    });

    it('is not found by dedicated number, even though `enabled` is ignored there', async () => {
        await seedConfig({ ownerId: 'u-1', settings: { voxpopNumber: '+15550002222', tier: 'paid' } });
        expect(await deps.findUidByDedicatedNumber('+15550002222')).toBeNull();
    });
});
