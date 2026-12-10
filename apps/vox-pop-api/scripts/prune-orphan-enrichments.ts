import { z } from 'zod';
import { closeNeonPool, getSql, isNeonConfigured } from '../src/lib/neon.js';
import { parseRows } from '../src/lib/sql-rows.js';
import { getAntiphonyPost } from '../src/lib/antiphony-client.js';
import { deletePostAppState } from '../src/adapters/outbound/postgres/erasure-store.js';
import { antiphonyEnvProblem } from './lib/antiphony-env.js';

/**
 * Remove Vox Pop state about posts Antiphony does not have.
 *
 * The admin Overview's "reply gap" is Antiphony's reply count minus the
 * replies Vox Pop holds a record for. A negative gap is records with no post
 * behind them: mostly carried over from the Firestore era, for posts that
 * never moved to Antiphony. They show on Ops as Errors with Gemini or storage
 * path messages, and `lib/reply-enrichment.ts` now marks a reply whose post
 * 404s past its grace window as one of them. This is the reviewed step that
 * removes them.
 *
 * ```bash
 * # Dry run (the default): checks every reply and prompt record against
 * # Antiphony and lists the ones whose post is missing. Writes nothing.
 * ANTIPHONY_API_BASE_URL=https://api.antiphony.dev APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run prune:orphans:prod -w @vox-pop/api
 *
 * # Then for real:
 * APPLY=1 … npm run prune:orphans:prod -w @vox-pop/api
 * ```
 *
 * Only a 404 or a 410 counts as missing. Any other answer (a timeout, a 5xx,
 * a 401) leaves the record alone and is listed, so a bad run removes nothing.
 * And if EVERY record comes back missing, nothing is removed either: that is
 * what a wrong `ANTIPHONY_API_BASE_URL` or tenant looks like, not a database
 * full of orphans.
 *
 * Removal is `deletePostAppState`, the one that runs when Antiphony reports a
 * post deleted, so it also clears prompt state, voicemail routing and staged
 * uploads keyed to the id. Safe to re-run.
 */

const IdRowSchema = z.object({ post_id: z.string(), source: z.enum(['reply', 'prompt']) });

type Verdict = 'present' | 'missing' | 'unknown';

async function listRecordIds(): Promise<z.infer<typeof IdRowSchema>[]> {
    const rows: unknown[] = await getSql()`
        SELECT post_id, 'reply' AS source FROM reply_enrichments
        UNION
        SELECT post_id, 'prompt' AS source FROM prompt_app_state
        ORDER BY source, post_id
    `;
    return parseRows(IdRowSchema, rows);
}

async function check(postId: string): Promise<{ verdict: Verdict; detail: string }> {
    const res = await getAntiphonyPost(null, postId);
    if (res.ok) return { verdict: 'present', detail: 'ok' };
    if (res.deleted) return { verdict: 'missing', detail: '410 deleted' };
    if (res.status === 404) return { verdict: 'missing', detail: '404 not found' };
    return { verdict: 'unknown', detail: `${res.status} ${res.errorBody?.error.message ?? ''}`.trim() };
}

async function main(): Promise<void> {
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

    const records = await listRecordIds();
    const missing: string[] = [];
    let present = 0;
    let unknown = 0;
    // Sequential: a few dozen ids, and a rate-limited upstream is the last
    // thing a cleanup run should provoke.
    for (const { post_id: postId, source } of records) {
        const { verdict, detail } = await check(postId);
        if (verdict === 'present') {
            present++;
            continue;
        }
        if (verdict === 'missing') missing.push(postId);
        else unknown++;
        console.log(`${verdict === 'missing' ? 'MISSING' : 'UNKNOWN'}  ${source.padEnd(6)}  ${postId}  ${detail}`);
    }
    console.log(`\n${records.length} records: ${present} present, ${missing.length} missing, ${unknown} unknown (left alone).`);

    if (missing.length > 0 && present === 0) {
        console.error('Every record checked is missing at Antiphony. That is a wrong ANTIPHONY_API_BASE_URL or tenant, not orphans. Nothing was removed.');
        process.exitCode = 1;
        return;
    }
    if (process.env.APPLY !== '1') {
        console.log('Dry run. Set APPLY=1 to remove the MISSING records; this cannot be undone.');
        return;
    }
    await deletePostAppState(missing);
    console.log(`Removed Vox Pop state for ${missing.length} post(s).`);
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
