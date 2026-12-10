import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { closeNeonPool, getSql, isNeonConfigured } from '../src/lib/neon.js';
import { isR2Configured } from '../src/lib/r2.js';
import { parseRows, sqlDate } from '../src/lib/sql-rows.js';
import { listOwnedPromptIds } from '../src/lib/account-deactivation.js';
import { eraseAccount, ErasureIncompleteError } from '../src/lib/account-erasure.js';
import { antiphonyEnvProblem } from './lib/antiphony-env.js';

/**
 * Erase every account except the ones named — the pre-beta clean slate.
 *
 * Each erasure is `eraseAccount` (`src/lib/account-erasure.ts`), the same one
 * `erase-account.ts` runs, so an account's posts go from Antiphony first and
 * its Postgres rows last. Never a hand-written DELETE: that would leave posts
 * on Antiphony that Vox Pop no longer knows about.
 *
 * ```bash
 * # Dry run (the default): lists every account as KEEP or ERASE, with any
 * # dedicated phone number. Writes nothing, and needs only DATABASE_URL.
 * npm run prune:accounts:prod -w @vox-pop/api -- \
 *   --keep vox-pop-master,bbthorson --operator <your did>
 * ```
 *
 * **To erase, use the admin console**, account by account (Users → the
 * account → Erase). It runs the same `eraseAccount` inside the BFF Worker,
 * which holds the app's Antiphony signing key; an operator shell normally
 * does not (`infra/did-web/README.md` § Minting it). `APPLY=1` remains for a
 * shell that does hold `APP_DID_SIGNING_KEY` and the R2 credentials, and adds
 * each account's prompt count on Antiphony to the list:
 *
 * ```bash
 * APPLY=1 APP_DID_SIGNING_KEY='<private JWK>' R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… \
 *   R2_SECRET_ACCESS_KEY=… npm run prune:accounts:prod -w @vox-pop/api -- --keep … --operator …
 * ```
 *
 * `--keep` takes uids or handles (a Vox Pop handle or a Bluesky handle, with or
 * without the `@`). Every entry must match exactly one account, or nothing
 * runs: a typo in a keep list would otherwise erase the account it meant.
 *
 * An account holding a **dedicated** phone number is refused under APPLY
 * until `--numbers-released` is passed. Erasure deletes the row that routes
 * the number, not the number: release it in Twilio first, or it keeps billing.
 *
 * Safe to re-run. Each erasure is idempotent, and one that stops partway is
 * reported and finished by running the same command again (exit code 2).
 */

const UserRowSchema = z.object({
    uid: z.string(),
    handle: z.string().nullable(),
    bluesky_handle: z.string().nullable(),
    bluesky_did: z.string().nullable(),
    tier: z.string(),
    created_at: sqlDate,
    dedicated_number: z.string().nullable(),
});
type UserRow = z.infer<typeof UserRowSchema>;

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

const normalize = (s: string): string => s.trim().replace(/^@/, '').toLowerCase();

/** The accounts a keep entry names: by uid, Vox Pop handle or Bluesky handle. */
function matches(row: UserRow, entry: string): boolean {
    const want = normalize(entry);
    return [row.uid, row.handle, row.bluesky_handle].some((v) => v !== null && normalize(v) === want);
}

async function listUsers(): Promise<UserRow[]> {
    // The dedicated-number predicate is `findUidByDedicatedNumber`'s, kept in
    // step by migration 0018: `numberKind = 'dedicated'`, or the older
    // `tier = 'paid'` spelling of the same thing.
    const rows: unknown[] = await getSql()`
        SELECT u.uid, u.handle, u.bluesky_handle, u.bluesky_did, u.tier, u.created_at,
               CASE WHEN cc.settings ->> 'numberKind' = 'dedicated' OR cc.settings ->> 'tier' = 'paid'
                    THEN cc.settings ->> 'voxpopNumber' END AS dedicated_number
        FROM users u
        LEFT JOIN connector_configs cc ON cc.owner_id = u.uid AND cc.connector_type = 'telephony'
        ORDER BY u.created_at
    `;
    return parseRows(UserRowSchema, rows);
}

function label(row: UserRow): string {
    const handles = [row.handle ? `@${row.handle}` : null, row.bluesky_handle].filter(Boolean).join(' / ');
    return `${row.uid}  ${handles || '(no handle)'}  ${row.tier}  created ${row.created_at.toISOString().slice(0, 10)}`;
}

async function main(): Promise<void> {
    const keepEntries = (arg('keep') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const operatorDid = arg('operator');
    if (keepEntries.length === 0 || !operatorDid?.startsWith('did:')) {
        console.error('Usage: prune-accounts --keep <uid|handle>[,<uid|handle>…] --operator <did:…> [--numbers-released]');
        process.exitCode = 1;
        return;
    }
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }
    // Erasing needs Antiphony and R2; listing needs only Postgres. So the dry
    // run works from any shell with DATABASE_URL, and APPLY checks the rest.
    const apply = process.env.APPLY === '1';
    const antiphonyProblem = antiphonyEnvProblem();
    if (apply && antiphonyProblem) {
        console.error(`${antiphonyProblem}\nErase from the admin console instead (Users → the account → Erase).`);
        process.exitCode = 1;
        return;
    }
    if (apply && !isR2Configured()) {
        console.error('R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required to delete avatars.');
        process.exitCode = 1;
        return;
    }

    const users = await listUsers();

    // Every keep entry must name exactly one account. Checked before anything
    // else is printed as ERASE, so a bad list never reaches APPLY.
    const keepUids = new Set<string>();
    for (const entry of keepEntries) {
        const hits = users.filter((u) => matches(u, entry));
        if (hits.length !== 1) {
            console.error(`--keep ${entry} matches ${hits.length} accounts; it must match exactly one. Nothing was changed.`);
            process.exitCode = 1;
            return;
        }
        keepUids.add(hits[0].uid);
    }

    const keep = users.filter((u) => keepUids.has(u.uid));
    const erase = users.filter((u) => !keepUids.has(u.uid));

    console.log(`KEEP (${keep.length})`);
    for (const u of keep) console.log(`  ${label(u)}`);
    console.log(`\nERASE (${erase.length})`);
    for (const u of erase) {
        // Antiphony is read only when this shell can sign for the app.
        let promptNote = '';
        if (!antiphonyProblem) {
            const prompts = await listOwnedPromptIds(null, u.uid);
            promptNote = prompts.ok ? `  ${prompts.ids.length} prompts` : `  prompts unreadable (${prompts.status})`;
        }
        const numberNote = u.dedicated_number ? `  DEDICATED NUMBER ${u.dedicated_number}` : '';
        console.log(`  ${label(u)}${promptNote}${numberNote}`);
    }

    const holdingNumbers = erase.filter((u) => u.dedicated_number);
    if (!apply) {
        if (holdingNumbers.length > 0) {
            console.log(`\n${holdingNumbers.length} account(s) to erase hold a dedicated number. Release them in Twilio first; the console refuses to erase them until then.`);
        }
        console.log('\nDry run. Erase each ERASE account from the admin console (Users → the account → Erase); this cannot be undone.');
        return;
    }
    if (holdingNumbers.length > 0 && !process.argv.includes('--numbers-released')) {
        console.error('\nRefusing: accounts to erase hold dedicated numbers. Release them in Twilio, then pass --numbers-released.');
        process.exitCode = 1;
        return;
    }

    // One at a time: each erasure loops Antiphony pages and writes its own
    // audit row, and there are few enough accounts that parallelism buys
    // nothing but a harder-to-read failure.
    const incomplete: string[] = [];
    for (const u of erase) {
        const requestId = `prune-${randomUUID()}`;
        try {
            const report = await eraseAccount({ uid: u.uid, operatorDid, requestId });
            console.log(`erased ${u.uid}: ${report.deletedPrompts} prompts, ${report.deletedPosts} posts (audit ${report.auditId})`);
        } catch (err) {
            if (err instanceof ErasureIncompleteError) {
                console.error(`incomplete ${u.uid} (audit ${err.auditId}): ${err.message}`);
                incomplete.push(u.uid);
                continue;
            }
            throw err;
        }
    }
    if (incomplete.length > 0) {
        console.error(`\n${incomplete.length} erasure(s) incomplete: ${incomplete.join(', ')}. Run the same command again to finish them.`);
        process.exitCode = 2;
    }
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
