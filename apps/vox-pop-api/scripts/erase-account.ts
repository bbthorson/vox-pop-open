import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { closeNeonPool, getSql, isNeonConfigured } from '../src/lib/neon.js';
import { parseRows } from '../src/lib/sql-rows.js';
import { isR2Configured } from '../src/lib/r2.js';
import { listOwnedPromptIds } from '../src/lib/account-deactivation.js';
import { eraseAccount, ErasureIncompleteError } from '../src/lib/account-erasure.js';
import { antiphonyEnvProblem } from './lib/antiphony-env.js';

/**
 * Erase one account, on request (`src/lib/account-erasure.ts` has what it
 * removes and why; `specs/drafts/partner-readiness.md` § 2.4 the decisions).
 * Run by an operator, never on a schedule: decision 3 is "no automatic
 * erasure".
 *
 * ```bash
 * # Dry run (the default): says whether the account exists and how many
 * # prompts it has. Writes nothing.
 * ANTIPHONY_API_BASE_URL=https://api.antiphony.dev APP_DID_SIGNING_KEY='<private JWK>' \
 *   R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
 *   npm run erase:account:prod -w @vox-pop/api -- --uid <uid> --operator <your did>
 *
 * # Then for real:
 * APPLY=1 … npm run erase:account:prod -w @vox-pop/api -- --uid <uid> --operator <your did>
 * ```
 *
 * Find the uid from the requester's verified email or phone in the admin
 * console, not from anything they wrote in the request. Never put their email
 * or phone on this command line: it would end up in shell history.
 *
 * Safe to re-run: every step is idempotent, and a run that stops partway
 * (exit code 2) is finished by running the same command again.
 */

/**
 * Whether the account has a `users` row. A direct read: the bindings'
 * `readErasureSubject` this used went with the DID it returned (#1141),
 * and nothing replaced it here, so the script failed at load until now.
 */
async function accountExists(uid: string): Promise<boolean> {
    const rows: unknown[] = await getSql()`SELECT uid FROM users WHERE uid = ${uid}`;
    return parseRows(z.object({ uid: z.string() }), rows).length > 0;
}

/**
 * Org prompts this user recorded. Until Phase 6 moves org prompts onto the
 * org's own group DID (`specs/organizations.md` § 3, "Account erasure"),
 * erasing the recorder deletes these posts on Antiphony too, so we warn in
 * dry-run and require an explicit override on `APPLY=1`.
 */
async function countAuthoredOrgPrompts(uid: string): Promise<number> {
    const rows: unknown[] = await getSql()`
        SELECT COUNT(*)::int AS count FROM org_prompts WHERE author_uid = ${uid}
    `;
    return parseRows(z.object({ count: z.number().int() }), rows)[0]?.count ?? 0;
}

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

function hasFlag(name: string): boolean {
    return process.argv.includes(`--${name}`);
}

async function main(): Promise<void> {
    const uid = arg('uid');
    const operatorDid = arg('operator');
    if (!uid || !operatorDid?.startsWith('did:')) {
        console.error('Usage: erase-account --uid <uid> --operator <did:…> [--allow-org-prompt-erasure]');
        process.exitCode = 1;
        return;
    }
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI.');
        process.exitCode = 1;
        return;
    }
    const antiphonyProblem = antiphonyEnvProblem();
    if (antiphonyProblem) {
        console.error(antiphonyProblem);
        process.exitCode = 1;
        return;
    }
    // Without R2 the avatar store falls back to an in-memory map, and the
    // avatars would be "deleted" from that instead of from the bucket.
    if (!isR2Configured()) {
        console.error('R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required to delete avatars.');
        process.exitCode = 1;
        return;
    }

    const orgPromptCount = await countAuthoredOrgPrompts(uid);

    if (process.env.APPLY !== '1') {
        const exists = await accountExists(uid);
        const prompts = await listOwnedPromptIds(null, uid);
        console.log(`Account ${uid}: ${exists ? 'exists' : 'no users row (already erased, or a wrong uid)'}.`);
        console.log(prompts.ok ? `${prompts.ids.length} prompts on Antiphony.` : `Could not list prompts (${prompts.status}).`);
        if (orgPromptCount > 0) {
            console.warn(
                `WARNING: ${orgPromptCount} org prompt(s) authored by ${uid} will also be deleted on Antiphony (pre-Phase 6). Pass --allow-org-prompt-erasure with APPLY=1 to proceed.`,
            );
        }
        console.log('Dry run. Set APPLY=1 to erase; this cannot be undone.');
        return;
    }

    if (orgPromptCount > 0 && !hasFlag('allow-org-prompt-erasure')) {
        console.error(
            `Refusing to erase ${uid}: ${orgPromptCount} org prompt(s) in org_prompts were authored by this user and would be deleted on Antiphony (specs/organizations.md § 3). Re-run with --allow-org-prompt-erasure to confirm.`,
        );
        process.exitCode = 1;
        return;
    }

    const requestId = `erase-${randomUUID()}`;
    try {
        const report = await eraseAccount({ uid, operatorDid, requestId });
        console.log(JSON.stringify(report, null, 2));
    } catch (err) {
        if (err instanceof ErasureIncompleteError) {
            console.error(`Erasure incomplete (audit ${err.auditId}): ${err.message}. Run the same command again.`);
            process.exitCode = 2;
            return;
        }
        throw err;
    }
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
