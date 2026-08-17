import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `person_enrichments`.
 *
 * The test that matters most here is the prefix-collision one at the bottom.
 * Everything else is ordinary CRUD; that one is the reason the port changed the
 * key shape rather than storing the concatenated id as a single column.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { postgresPersonEnrichmentsDependencies: deps } = await import(
    './person-enrichments-dependencies.js'
);

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    // `alice` / `alice_bob` are the prefix-collision pair below.
    await harness.seedUsers('viewer-1', 'viewer-2', 'viewer-nobody', 'alice', 'alice_bob');
});
afterAll(() => harness.close());

describe('getEnrichment / setEnrichment', () => {
    it('returns null when nothing is stored', async () => {
        expect(await deps.getEnrichment('viewer-1', 'target-1')).toBeNull();
    });

    it('upserts on first write and rebuilds the composite id on read', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', {
            displayName: 'Jane from the podcast',
            notes: 'met at the meetup',
            tags: ['vip', 'guest'],
        });

        const read = await deps.getEnrichment('viewer-1', 'target-1');

        expect(read).toMatchObject({
            // The record's `id` stays the concatenated string even though the
            // storage key is composite — that contract is unchanged.
            id: 'viewer-1_target-1',
            displayName: 'Jane from the podcast',
            notes: 'met at the meetup',
            tags: ['vip', 'guest'],
        });
    });

    it('leaves omitted fields untouched on a partial update', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', {
            displayName: 'Jane',
            notes: 'the original note',
            tags: ['vip'],
        });

        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'an edited note' });

        expect(await deps.getEnrichment('viewer-1', 'target-1')).toMatchObject({
            displayName: 'Jane',
            notes: 'an edited note',
            tags: ['vip'],
        });
    });

    it("treats '' as a value, so the viewer can clear their own label", async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { displayName: 'Jane' });
        await deps.setEnrichment('viewer-1', 'target-1', { displayName: '' });

        // Not "left at Jane" — the guard is on jsonb key presence, never on
        // falsiness, which is the whole point.
        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.displayName).toBe('');
    });

    it('stamps lastUpdated on write', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'x' });
        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.lastUpdated).toBeInstanceOf(Date);
    });

    it('scopes reads by viewer — one viewer cannot read another as a target pair', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'alice on bob' });
        await deps.setEnrichment('viewer-2', 'target-1', { notes: 'carol on bob' });

        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.notes).toBe('alice on bob');
        expect((await deps.getEnrichment('viewer-2', 'target-1'))?.notes).toBe('carol on bob');
    });
});

describe('appendAlias', () => {
    it('creates the row when the viewer has no prior enrichment for the primary', async () => {
        await deps.appendAlias('viewer-1', 'target-1', 'uid:abc');
        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.aliases).toEqual(['uid:abc']);
    });

    it('appends further aliases', async () => {
        await deps.appendAlias('viewer-1', 'target-1', 'uid:abc');
        await deps.appendAlias('viewer-1', 'target-1', 'tel:+15550001111');

        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.aliases).toEqual([
            'uid:abc',
            'tel:+15550001111',
        ]);
    });

    it('is idempotent — declaring the same merge twice does not grow the array', async () => {
        // The Firestore spelling was `arrayUnion`, which dedups server-side.
        await deps.appendAlias('viewer-1', 'target-1', 'uid:abc');
        await deps.appendAlias('viewer-1', 'target-1', 'uid:abc');

        expect((await deps.getEnrichment('viewer-1', 'target-1'))?.aliases).toEqual(['uid:abc']);
    });

    it('does not disturb notes or tags already on the row', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'keep me', tags: ['vip'] });
        await deps.appendAlias('viewer-1', 'target-1', 'uid:abc');

        expect(await deps.getEnrichment('viewer-1', 'target-1')).toMatchObject({
            notes: 'keep me',
            tags: ['vip'],
            aliases: ['uid:abc'],
        });
    });
});

describe('listViewerEnrichments', () => {
    it('returns every row the viewer owns', async () => {
        await deps.setEnrichment('viewer-1', 'target-1', { notes: 'one' });
        await deps.setEnrichment('viewer-1', 'target-2', { notes: 'two' });

        const all = await deps.listViewerEnrichments('viewer-1');
        expect(all.map((r) => r.id).sort()).toEqual(['viewer-1_target-1', 'viewer-1_target-2']);
    });

    it('returns nothing for a viewer with no enrichments', async () => {
        expect(await deps.listViewerEnrichments('viewer-nobody')).toEqual([]);
    });

    it('does not leak another viewer whose uid extends this one', async () => {
        // The regression this port exists to prevent. Firestore matched a
        // documentId() prefix range from `alice_`, and every document owned by
        // a viewer named `alice_bob` — id `alice_bob_<target>` — also starts
        // with `alice_`. Alice would have read Alice-Bob's private CRM notes.
        //
        // `WHERE viewer_uid = $1` cannot do that, and this asserts it directly
        // rather than trusting that uids never contain the separator.
        await deps.setEnrichment('alice', 'target-1', { notes: "alice's own note" });
        await deps.setEnrichment('alice_bob', 'target-1', { notes: "alice_bob's private note" });

        const alices = await deps.listViewerEnrichments('alice');

        expect(alices).toHaveLength(1);
        expect(alices[0]?.notes).toBe("alice's own note");

        // And the other direction: alice_bob sees only their own.
        const aliceBobs = await deps.listViewerEnrichments('alice_bob');
        expect(aliceBobs).toHaveLength(1);
        expect(aliceBobs[0]?.notes).toBe("alice_bob's private note");
    });

    it('skips a drifted row rather than failing the whole list', async () => {
        await deps.setEnrichment('viewer-1', 'good', { notes: 'fine' });
        // `tags` entries are capped at 64 chars by the schema.
        await harness.db.query(
            `INSERT INTO person_enrichments (viewer_uid, target_uid, tags)
             VALUES ('viewer-1', 'drifted', ARRAY[$1]::text[])`,
            ['x'.repeat(65)],
        );

        const all = await deps.listViewerEnrichments('viewer-1');
        expect(all.map((r) => r.id)).toEqual(['viewer-1_good']);
    });
});
