import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { loadMigrations } from '../../../../../migrations/load.js';
import { createPgHarness } from './harness.js';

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
        expect(files).toContain('0004_wave4_identity_orgs.sql');
        expect(files).toContain('0005_wave4_foreign_keys.sql');
        expect(files).toContain('0006_phase4_stores.sql');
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

    /**
     * Two files sharing a number still both apply (the ledger keys on the full
     * filename), but their relative order is then decided by whatever follows
     * the number, which nobody chose. That is how two PRs merged the same day
     * each added a `0016`, and nothing failed.
     *
     * The pair below is grandfathered: both are recorded as applied in
     * production under these exact names, and renaming either would make the
     * runner treat it as new. Never add to this list; take the next free
     * number instead.
     */
    it('gives every migration its own number', () => {
        const GRANDFATHERED = new Set(['0016_clear_legacy_bucket_avatars.sql', '0016_users_clear_email.sql']);
        const byNumber = new Map<string, string[]>();
        for (const { filename } of loadMigrations()) {
            if (GRANDFATHERED.has(filename)) continue;
            const number = filename.slice(0, 4);
            byNumber.set(number, [...(byNumber.get(number) ?? []), filename]);
        }
        const duplicates = [...byNumber.values()].filter((files) => files.length > 1);
        expect(duplicates, `migrations sharing a number: ${JSON.stringify(duplicates)}`).toEqual([]);
    });

    /**
     * The grandfathered pair above must not become a loophole: a third file
     * numbered 0016 is a new duplicate like any other.
     */
    it('allows no other migration numbered 0016', () => {
        const sixteen = loadMigrations()
            .map((m) => m.filename)
            .filter((f) => f.startsWith('0016_'));
        expect(sixteen).toEqual(['0016_clear_legacy_bucket_avatars.sql', '0016_users_clear_email.sql']);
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
    // An explicit timeout because this is the one test that must boot an EMPTY
    // cluster (`initdb`, ~2.5s of CPU on its own), and it applies the DDL
    // twice. On a loaded runner with coverage on that passed the 5s default.
    it('applies to an empty database, and applies again without error', { timeout: 30_000 }, async () => {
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
            // connector_configs, prompt_app_state, screening_rules,
            // user_app_state, user_sip, users, voicemail_extensions. Wave 2
            // (0002): people, person_enrichments, reply_enrichments. Wave 3
            // (0003): the three atproto_* tables and refresh_tokens. Wave 4
            // (0004): handles and the three organization* tables — 0005 adds
            // only constraints, which is why it contributes no row here. Phase
            // 4 (0006): idempotency_keys, pending_uploads, rate_limits. The
            // admin console (0009): admin_audit. Personal API keys (0012):
            // api_keys. Push devices (0013): push_tokens, replacing fcm_tokens.
            // Expo tickets awaiting a receipt (0014): push_receipts. AT Protocol
            // sign-in for repliers (0017): atproto_responder_handoffs. Inbound
            // audio webhooks (0021): inbound_webhooks.
            // org content (0023): org_prompts, org_people, org_person_enrichments.
            // Org phase 5 (0024): org_prompt_follows, org_settings.
            // Org phase 6 M1 (0027): atproto_group_oauth, organization_groups.
            // Content reports (0028): content_reports.
            // Atproto handle URLs (0029): atproto_handle_aliases.
            // Bluesky posting (0030): columns on atproto_oauth_states & prompt_app_state.
            // Caller-ID verification (0031): caller_verifications, sms_opt_outs.
            // AT Protocol follow graph (0032): atproto_profiles_cache, atproto_relationships.
            // Org phase 6 M2 (0033): org_group_write_queue, org_remote_replies.
            expect(rows.map((r) => r.tablename)).toEqual([
                'admin_audit',
                'api_keys',
                'atproto_group_oauth',
                'atproto_handle_aliases',
                'atproto_handoff_codes',
                'atproto_oauth_states',
                'atproto_profiles_cache',
                'atproto_relationships',
                'atproto_responder_handoffs',
                'caller_verifications',
                'connector_configs',
                'content_reports',
                'handles',
                'idempotency_keys',
                'inbound_webhooks',
                'org_group_write_queue',
                'org_people',
                'org_person_enrichments',
                'org_prompt_follows',
                'org_prompts',
                'org_remote_replies',
                'org_settings',
                'organization_groups',
                'organization_invites',
                'organization_members',
                'organizations',
                'pending_uploads',
                'people',
                'person_enrichments',
                'private_prompt_blocks',
                'private_prompts',
                'prompt_app_state',
                'push_receipts',
                'push_tokens',
                'rate_limits',
                'refresh_tokens',
                'reply_enrichments',
                'screening_rules',
                'sms_opt_outs',
                'user_app_state',
                'user_sip',
                'users',
                'voicemail_extensions',
            ]);
        } finally {
            await db.close();
        }
    });

    /**
     * 0005 is the one migration that adds no table, and the one whose
     * idempotence is hand-written: Postgres has no `ADD CONSTRAINT IF NOT
     * EXISTS`, so the file guards each constraint against `pg_constraint`
     * itself. The double-apply above already proves the guard works; this
     * proves the guard is not *all* it does — that every column the
     * `-- WAVE 4:` markers named actually ended up constrained.
     *
     * Named explicitly rather than counted, because the failure worth catching
     * is a typo in one entry of that file's VALUES list, which a count of
     * eleven would not notice.
     */
    it('constrains every deferred uid column to users', async () => {
        // Needs a migrated database, not an empty one, so it takes the
        // harness's snapshot rather than paying for another `initdb`.
        const { db } = await createPgHarness();
        try {

            const { rows } = await db.query<{ conname: string }>(
                `SELECT c.conname
                 FROM pg_constraint c
                 JOIN pg_class ref ON ref.oid = c.confrelid
                 WHERE c.contype = 'f' AND ref.relname = 'users'
                 ORDER BY c.conname`,
            );
            // `api_keys` (0012), `push_tokens` (0013), `push_receipts` (0014),
            // `atproto_responder_handoffs` (0017), `inbound_webhooks` (0021), and the private prompt tables (0036)
            // declare their constraint inline, being newer than the backfill
            // that made the others deferred.
            expect(rows.map((r) => r.conname)).toEqual([
                'api_keys_uid_fkey',
                'atproto_handoff_codes_uid_fkey',
                'atproto_responder_handoffs_uid_fkey',
                'connector_configs_owner_id_fkey',
                'inbound_webhooks_uid_fkey',
                'organization_members_uid_fkey',
                'people_owner_uid_fkey',
                'person_enrichments_viewer_uid_fkey',
                'private_prompt_blocks_sender_uid_fkey',
                'private_prompts_author_uid_fkey',
                'push_receipts_uid_fkey',
                'push_tokens_uid_fkey',
                'refresh_tokens_uid_fkey',
                'screening_rules_owner_id_fkey',
                'user_app_state_uid_fkey',
                'user_sip_uid_fkey',
                'voicemail_extensions_uid_fkey',
            ]);
        } finally {
            await db.close();
        }
    });
});
