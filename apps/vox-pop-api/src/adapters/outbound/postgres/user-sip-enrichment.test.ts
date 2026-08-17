import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `user_sip`.
 *
 * One boolean, three ways of being false — and the three are the whole test.
 * `users-channels.ts` aggregates several independent sources into one
 * read-model, so this must degrade its own channel rather than the endpoint:
 * no row, an unusable row, and a failing read all have to answer `false`.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { hasSipEnrichment } = await import('./user-sip-enrichment.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function seedSip(uid: string, provider: string): Promise<void> {
    await harness.db.query(
        `INSERT INTO user_sip (uid, sip_uri, sip_username, sip_secret, provider)
         VALUES ($1, 'sip:u@example.invalid', 'u', 's3cret', $2)`,
        [uid, provider],
    );
}

describe('hasSipEnrichment', () => {
    it('is true for a complete, valid enrichment', async () => {
        await seedSip('u-1', 'twilio');
        expect(await hasSipEnrichment('u-1')).toBe(true);
    });

    it('is false when the user has no row', async () => {
        expect(await hasSipEnrichment('u-1')).toBe(false);
    });

    /**
     * The DDL deliberately puts no CHECK on `provider`, so the row can exist and
     * still not be a reachable address. This is the assertion that keeps the
     * Zod validation from being decorative — delete `safeParse` and only this
     * test fails.
     */
    it('is false for a row whose provider the schema does not recognise', async () => {
        await seedSip('u-1', 'some-future-carrier');
        expect(await hasSipEnrichment('u-1')).toBe(false);
    });

    it('does not read another user enrichment', async () => {
        await seedSip('u-2', 'twilio');
        expect(await hasSipEnrichment('u-1')).toBe(false);
    });

    /**
     * A Postgres outage is a failure mode this endpoint did not have before
     * Phase C. It must still degrade to "unconfigured" rather than 500 the whole
     * channels projection.
     */
    it('swallows a read failure into false rather than throwing', async () => {
        await harness.db.exec('DROP TABLE user_sip');
        try {
            await expect(hasSipEnrichment('u-1')).resolves.toBe(false);
        } finally {
            // Put the schema back for whatever runs next — `reset()` only
            // truncates, so a dropped table would stay dropped.
            await harness.db.exec(`
                CREATE TABLE user_sip (
                    uid text PRIMARY KEY, sip_uri text NOT NULL, sip_username text NOT NULL,
                    sip_secret text NOT NULL, provider text NOT NULL,
                    created_at timestamptz NOT NULL DEFAULT now(),
                    updated_at timestamptz NOT NULL DEFAULT now()
                )
            `);
        }
    });
});
