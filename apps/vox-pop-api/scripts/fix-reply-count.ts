import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import { getPromptAppState } from '../src/lib/ports/bindings.js';

/**
 * Set one prompt's `reply_count` to a known-correct value.
 *
 * ```bash
 * POST_ID=3miadskrlc2n3 EXPECTED_FROM=9 SET_TO=10 \
 *   npm run fix:reply-count:prod -w @vox-pop/api
 * ```
 *
 * ## Why this exists (2026-08-16)
 *
 * `prompt_app_state.reply_count` for `3miadskrlc2n3` read 9 against a thread of
 * 10 replies. The obvious suspect was the best-effort increment in
 * `lib/reply-creation.ts` — it catches, logs, and swallows, so a transient
 * failure drifts the counter permanently. That is a real hazard, but it is
 * **not** what happened here.
 *
 * The counter was introduced on 2026-07-03 (dc696f7e, "Antiphony read
 * composition (F2)") with no backfill of replies that already existed. It
 * started at zero and has counted forward correctly ever since. The thread's
 * ten replies, by their TID timestamps:
 *
 * ```
 *   3mj7ux43olsn3   2026-04-11    <- predates the counter by ~3 months
 *   3mqrisagb5sma   2026-07-16
 *   ... seven more ...
 *   3mt7g5hsqkkr2   2026-08-16T14:39:53.834Z
 * ```
 *
 * Nine replies postdate 2026-07-03, and the counter read exactly nine. The
 * last one's increment landed too — Firestore's `updateTime` on the source
 * document was 14:39:54, one second after that reply's TID. So the swallowed
 * increment has dropped nothing in six weeks of operation; this is a one-time
 * seeding gap, and a one-time correction is the whole fix.
 *
 * Kept in the tree rather than run as an ad-hoc `psql` statement for the reason
 * every other script here is: the connection string comes from Secret Manager
 * via the `:prod` script and never touches a command line, and what was run
 * against production is reviewable afterwards.
 *
 * ## The guard
 *
 * The update is conditional on the row still holding `EXPECTED_FROM`. Re-running
 * after a successful run is a no-op rather than a second increment, and if the
 * live value has moved since it was read (a real reply landed between the
 * verify and this write), the script refuses instead of clobbering it.
 */

function requireEnv(name: string): string {
    const value = process.env[name];
    if (!value) {
        console.error(`${name} is required. See the usage block at the top of this file.`);
        process.exit(1);
    }
    return value;
}

function requireIntEnv(name: string): number {
    const raw = requireEnv(name);
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) {
        console.error(`${name} must be a non-negative integer, got: ${raw}`);
        process.exit(1);
    }
    return value;
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }

    const postId = requireEnv('POST_ID');
    const expectedFrom = requireIntEnv('EXPECTED_FROM');
    const setTo = requireIntEnv('SET_TO');

    // Read through the adapter, not raw SQL — the same claim `verify-wave1.ts`
    // makes, for the same reason: what matters is the value the BFF serves.
    const before = await getPromptAppState(postId);
    console.log(`before: ${postId} -> ${before.replyCount} replies, ${before.status}`);

    if (before.replyCount === setTo) {
        console.log(`already ${setTo}; nothing to do.`);
        return;
    }

    // `WHERE reply_count = ${expectedFrom}` is the guard, enforced by the
    // database rather than by the read above — between that read and this
    // statement a concurrent reply could have incremented the row.
    const rows = (await getSql()`
        UPDATE prompt_app_state
           SET reply_count = ${setTo},
               updated_at  = now()
         WHERE post_id     = ${postId}
           AND reply_count = ${expectedFrom}
        RETURNING post_id
    `) as { post_id: string }[];

    if (rows.length === 0) {
        console.error(
            `refused: ${postId} does not hold reply_count=${expectedFrom} ` +
                `(read ${before.replyCount}). Nothing was written.`,
        );
        process.exitCode = 1;
        return;
    }

    const after = await getPromptAppState(postId);
    console.log(`after:  ${postId} -> ${after.replyCount} replies, ${after.status}`);
    console.log(after.replyCount === setTo ? 'ok' : 'FAIL — the adapter does not read back the written value');
    if (after.replyCount !== setTo) process.exitCode = 1;
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
