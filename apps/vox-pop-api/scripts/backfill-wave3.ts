import { getAdminDb } from '../src/lib/firebase-admin.js';
import { getSql, isNeonConfigured } from '../src/lib/neon.js';

/**
 * Copy the ONE Wave 3 collection worth copying: `atproto_oauth_sessions`.
 *
 * ```bash
 * npm run backfill:wave3:prod -w @vox-pop/api -- --dry-run
 * npm run backfill:wave3:prod -w @vox-pop/api
 * ```
 *
 * The general rules are `backfill-wave1.ts`'s and unchanged: the secret comes
 * from Secret Manager rather than the command line, every write is an
 * idempotent upsert, nothing is deleted from Firestore, and re-running after
 * the cutover would overwrite fresh Postgres rows with stale Firestore ones.
 *
 * ## Why three of the four tables are deliberately NOT copied
 *
 * Wave 3 moves **credentials**, which changes the calculus that made Waves 1
 * and 2 obvious copies. Copying a live credential means it exists in two
 * places, and the benefit — a rollback that preserves sessions — is worth
 * approximately nothing when the cost of losing them is "log in again".
 *
 * | Table | Copied? | Why |
 * |---|---|---|
 * | `refresh_tokens` | **no** | A family is one login. Losing it costs one sign-in, and copying it would duplicate a revocable credential into a second store where revoking it does not reach. |
 * | `atproto_oauth_states` | **no** | 10-second-to-10-minute crypto material for an OAuth handshake that is *in flight right now*. Anything copied would almost certainly be expired before the cutover finished. |
 * | `atproto_handoff_codes` | **no** | 120-second single-use codes. Same reasoning, more so. |
 * | `atproto_oauth_sessions` | **yes** | No TTL, and losing one means re-authorizing against a PDS — a real interaction with Bluesky, not just a login form. This is the only Wave 3 row whose loss costs more than a re-entry. |
 *
 * The ciphertext moves as-is. apps/web encrypts it with `SESSION_ENCRYPTION_KEY`
 * before it ever reaches a store, so this copies an opaque blob and no key is
 * involved on either side.
 */

const DRY_RUN = process.argv.includes('--dry-run');

const counts = new Map<string, number>();
function tally(table: string, n = 1): void {
    counts.set(table, (counts.get(table) ?? 0) + n);
}

/** `atproto_oauth_sessions/{did}` → `atproto_oauth_sessions`. */
async function backfillOAuthSessions(): Promise<void> {
    const snap = await getAdminDb().collection('atproto_oauth_sessions').get();

    for (const doc of snap.docs) {
        const ciphertext = doc.data()?.ciphertext;
        if (typeof ciphertext !== 'string' || !ciphertext) {
            // A row with no usable ciphertext is what the adapter would have
            // evicted on read. Skipping it loudly beats copying a corpse into a
            // NOT NULL column and failing the whole run on it.
            console.error(`  SKIPPED atproto_oauth_sessions/${doc.id} — no usable ciphertext`);
            tally('atproto_oauth_sessions:skipped');
            continue;
        }

        tally('atproto_oauth_sessions');
        if (DRY_RUN) continue;
        await getSql()`
            INSERT INTO atproto_oauth_sessions (key, ciphertext, updated_at)
            VALUES (${doc.id}, ${ciphertext}, now())
            ON CONFLICT (key) DO UPDATE
                SET ciphertext = EXCLUDED.ciphertext, updated_at = now()
        `;
    }
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI. Nothing to back fill into.');
        process.exitCode = 1;
        return;
    }

    console.log(DRY_RUN ? '— dry run, nothing will be written —' : 'Backfilling Firestore → Postgres (Wave 3)…');
    console.log('Only `atproto_oauth_sessions` is copied — see this script s header for why.\n');

    await backfillOAuthSessions();

    console.log(DRY_RUN ? '\nWould write:' : '\nWrote:');
    if (counts.size === 0) console.log('  (nothing — no source documents found)');
    for (const [table, n] of [...counts].sort()) {
        console.log(`  ${table.padEnd(34)} ${n}`);
    }

    console.log(
        '\nRefresh tokens, OAuth states and handoff codes were NOT copied by design.\n' +
            'Everyone signs in again after the cutover; that is the intended cost.',
    );
    console.log('\nNow run: npm run verify:wave3:prod -w @vox-pop/api');
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
