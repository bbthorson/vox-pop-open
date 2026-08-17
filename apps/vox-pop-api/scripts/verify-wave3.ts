import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import {
    selectedStore,
    readOAuthSession,
    createRefreshToken,
    rotateRefreshToken,
    revokeRefreshFamily,
} from '../src/lib/ports/bindings.js';

/**
 * Read Wave 3 back **through the adapters**, and exercise rotation end to end.
 *
 * ```bash
 * npm run verify:wave3:prod -w @vox-pop/api
 * ```
 *
 * ## This one is not purely a read, and that is deliberate
 *
 * `verify-wave1` and `verify-wave2` only read, because their tables were
 * backfilled and the question was "can the app serve what was copied". Wave 3
 * copies almost nothing — three of its four tables start empty on purpose — so
 * a read-only check would verify an empty database and pass vacuously.
 *
 * The thing actually worth verifying here is that **rotation works against real
 * Neon**, including the interactive transaction, because that is the one code
 * path the PGlite harness cannot prove: PGlite is a single connection, so
 * `SELECT … FOR UPDATE` never blocks there and `getPool()` is a formality. Here
 * it is a real WebSocket session against a real server.
 *
 * So this creates a throwaway refresh family under a reserved uid, rotates it,
 * asserts the successor, and revokes the family — leaving nothing behind. It
 * touches no real user's sessions.
 *
 * ## The probe needs a `users` row, as of Wave 4
 *
 * `0005_wave4_foreign_keys.sql` gave `refresh_tokens.uid` a foreign key to
 * `users(uid)`, which is the point of that migration: a uid holding a session
 * provably has a profile. The probe uid held neither, so this script created it
 * a row and removes it again — and the cleanup is a plain `DELETE FROM users`
 * because that same foreign key cascades the token rows with it.
 */

const PROBE_UID = '__verify_wave3_probe__';

let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${label.padEnd(34)} ${detail}`);
    if (!ok) failures++;
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }

    const store = selectedStore();
    console.log(`Selected store: ${store}\n`);
    if (store !== 'postgres') {
        console.error('Expected the Postgres bindings to be selected. Aborting.');
        process.exitCode = 1;
        return;
    }

    const sql = getSql();

    // See the header: the FK Wave 4 added means the probe uid needs a row.
    await sql`INSERT INTO users (uid) VALUES (${PROBE_UID}) ON CONFLICT DO NOTHING`;

    console.log('Row counts:');
    for (const table of [
        'refresh_tokens',
        'atproto_oauth_states',
        'atproto_oauth_sessions',
        'atproto_handoff_codes',
    ]) {
        const rows = (await sql.query(`SELECT count(*)::int AS n FROM ${table}`)) as { n: number }[];
        console.log(`  ${table.padEnd(26)} ${rows[0]?.n ?? 0}`);
    }

    console.log('\nReads through the adapters:');

    // --- the one backfilled table ---
    const sessions = (await sql`SELECT key FROM atproto_oauth_sessions`) as { key: string }[];
    if (sessions.length === 0) {
        console.log('  --   atproto_oauth_sessions        (none stored)');
    }
    for (const { key } of sessions) {
        const ciphertext = await readOAuthSession(key);
        check(
            'readOAuthSession',
            typeof ciphertext === 'string' && ciphertext.length > 0,
            ciphertext
                ? `${key}: ${ciphertext.length} bytes of ciphertext`
                : `${key} read back empty — the backfill copied a row the adapter cannot serve`,
        );
    }

    // --- rotation, against real Neon ---
    console.log('\nRotation (live, against a throwaway family):');
    let probeFamily: string | null = null;
    try {
        const first = await createRefreshToken(PROBE_UID, 'creator');
        probeFamily = first.familyId;

        const rotated = await rotateRefreshToken(first.token);
        check(
            'rotateRefreshToken',
            rotated.ok,
            rotated.ok
                ? `issued a successor in family ${rotated.next.familyId.slice(0, 8)}…`
                : `returned ${rotated.reason} — the interactive transaction did not complete`,
        );

        if (rotated.ok) {
            check(
                'successor inherits family',
                rotated.next.familyId === first.familyId,
                `${rotated.next.familyId === first.familyId ? 'same' : 'DIFFERENT'} family`,
            );
            check(
                'successor inherits audience',
                rotated.next.audience === 'creator',
                `audience=${rotated.next.audience}`,
            );

            // Spending the original again immediately is inside the grace
            // window, so it must succeed rather than trip reuse detection.
            const raced = await rotateRefreshToken(first.token);
            check(
                'grace window',
                raced.ok,
                raced.ok ? 'a racing re-spend still succeeds' : `returned ${raced.reason}`,
            );
        }
    } finally {
        if (probeFamily) await revokeRefreshFamily(probeFamily);
        // Cascades any token row the revoke missed — `refresh_tokens_uid_fkey`
        // is `ON DELETE CASCADE`, which is the property that also guarantees a
        // deleted user cannot leave a redeemable family behind.
        await sql`DELETE FROM users WHERE uid = ${PROBE_UID}`;
        const left = (await sql`
            SELECT count(*)::int AS n FROM refresh_tokens WHERE uid = ${PROBE_UID}
        `) as { n: number }[];
        check(
            'probe cleaned up',
            (left[0]?.n ?? 0) === 0,
            `${left[0]?.n ?? 0} probe row(s) remaining`,
        );
    }

    console.log(
        failures === 0
            ? '\nAll adapter reads and the live rotation succeeded.'
            : `\n${failures} check(s) FAILED — do not deploy.`,
    );
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
