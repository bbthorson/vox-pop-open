import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../../../../../migrations/load.js';

/**
 * The migration loader and the DDL it loads.
 *
 * `scripts/migrate.ts` itself is not tested here — its ledger logic needs a
 * real `getPool()` and a database it is allowed to keep state in, which is an
 * integration concern, not a unit one. What *is* testable, and what actually
 * goes wrong, is covered:
 *
 *  - **Ordering.** A filename without a zero-padded prefix sorts wrong
 *    (`10` before `2`), and the symptom is a migration silently applied out of
 *    order rather than an error.
 *  - **Checksum stability.** The runner refuses to re-run a file whose checksum
 *    moved. If the checksum were not a pure function of the bytes, that refusal
 *    would fire spuriously on every run.
 *  - **The DDL applies.** Every adapter test proves this incidentally by booting
 *    the harness; this proves it directly, and proves it applies *twice* —
 *    `CREATE TABLE IF NOT EXISTS` is what lets a partially-applied migration be
 *    re-run rather than needing to be unpicked by hand.
 */

describe('loadMigrations', () => {
    it('finds the wave migrations', () => {
        const files = loadMigrations().map((m) => m.filename);
        expect(files).toContain('0001_wave1_leaf_adapters.sql');
        expect(files).toContain('0002_wave2_enrichment_crm.sql');
        expect(files).toContain('0003_wave3_auth_state.sql');
    });

    it('returns them in lexicographic filename order', () => {
        const files = loadMigrations().map((m) => m.filename);
        expect(files).toEqual([...files].sort());
    });

    /**
     * The zero-padded prefix is the whole ordering scheme. `1_x.sql` and
     * `10_x.sql` would sort before `2_x.sql`, so the convention has to be
     * enforced rather than remembered.
     */
    it('names every migration with a zero-padded numeric prefix', () => {
        for (const { filename } of loadMigrations()) {
            expect(filename).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
        }
    });

    it('produces a stable checksum across reads', () => {
        const first = loadMigrations();
        const second = loadMigrations();
        expect(second.map((m) => m.checksum)).toEqual(first.map((m) => m.checksum));
    });

    it('gives different files different checksums', () => {
        const checksums = loadMigrations().map((m) => m.checksum);
        expect(new Set(checksums).size).toBe(checksums.length);
    });
});

describe('the DDL', () => {
    it('applies to an empty database, and applies again without error', async () => {
        const db = new PGlite();
        try {
            for (const { sql } of loadMigrations()) await db.exec(sql);
            // Re-running is the recovery path for a migration that failed
            // partway, so it has to be safe rather than merely usually safe.
            for (const { sql } of loadMigrations()) await db.exec(sql);

            const { rows } = await db.query<{ tablename: string }>(
                `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
            );
            // Alphabetical, so the waves interleave. Wave 1 (0001):
            // connector_configs, fcm_tokens, prompt_app_state, screening_rules,
            // user_app_state, user_sip, users, voicemail_extensions. Wave 2
            // (0002): people, person_enrichments, reply_enrichments. Wave 3
            // (0003): the three atproto_* tables and refresh_tokens.
            expect(rows.map((r) => r.tablename)).toEqual([
                'atproto_handoff_codes',
                'atproto_oauth_sessions',
                'atproto_oauth_states',
                'connector_configs',
                'fcm_tokens',
                'people',
                'person_enrichments',
                'prompt_app_state',
                'refresh_tokens',
                'reply_enrichments',
                'screening_rules',
                'user_app_state',
                'user_sip',
                'users',
                'voicemail_extensions',
            ]);
        } finally {
            await db.close();
        }
    });
});
