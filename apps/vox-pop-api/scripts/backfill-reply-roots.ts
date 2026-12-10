import { closeNeonPool, getSql, isNeonConfigured } from '../src/lib/neon.js';
import { callAntiphonyJson } from '../src/lib/antiphony-client.js';
import { AntiphonyPostViewSchema, postIdFromUri } from '../src/lib/antiphony-post-view.js';
import { listReplyIdsMissingRoot, setReplyRootPostId } from '../src/adapters/outbound/postgres/reply-app-enrichment.js';
import { antiphonyEnvProblem } from './lib/antiphony-env.js';

/**
 * Fill `reply_enrichments.root_post_id` for rows written before migration 0011.
 *
 * ```bash
 * # Dry run (the default): reads Antiphony, prints what it would write.
 * ANTIPHONY_API_BASE_URL=https://api.antiphony.dev APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run backfill:reply-roots:prod -w @vox-pop/api
 *
 * # Then for real:
 * APPLY=1 ANTIPHONY_API_BASE_URL=… APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run backfill:reply-roots:prod -w @vox-pop/api
 * ```
 *
 * The prompt `analytics` rollup groups replies by this column, so until it runs
 * a prompt's average and sentiment only reflect replies created after 0011
 * shipped. New replies get the column from `reply-creation.ts`; this is the
 * one-time repair for the rest, and the re-run for any row whose best-effort
 * write there failed.
 *
 * Each reply's root comes from Antiphony (`record.reply.root.uri`), because
 * nothing in this database knows it. Safe to re-run: it only ever selects rows
 * whose root is still NULL, and `setReplyRootPostId` touches nothing else.
 *
 * A reply Antiphony no longer has (deleted upstream) is skipped and listed, not
 * guessed at. Its row stays out of every rollup, which is the right answer for
 * a reply that no longer exists.
 */

const PAGE = 100;

async function rootOf(postId: string): Promise<{ root: string } | { skip: string }> {
    const res = await callAntiphonyJson<unknown>(null, 'GET', `/api/v1/posts/${encodeURIComponent(postId)}`);
    if (!res.ok) return { skip: `Antiphony ${res.status}` };
    const parsed = AntiphonyPostViewSchema.safeParse(res.data);
    if (!parsed.success) return { skip: 'post view failed validation' };
    const rootUri = parsed.data.record.reply?.root?.uri;
    if (!rootUri) return { skip: 'not a reply (no thread root)' };
    return { root: postIdFromUri(rootUri) };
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
    const apply = process.env.APPLY === '1';

    const [{ n: total }] = (await getSql()`
        SELECT count(*)::int AS n FROM reply_enrichments WHERE root_post_id IS NULL
    `) as { n: number }[];
    console.log(`${total} rows without a root. ${apply ? 'Writing.' : 'Dry run — set APPLY=1 to write.'}`);

    let after: string | undefined;
    let written = 0;
    const skipped: string[] = [];

    for (;;) {
        const ids = await listReplyIdsMissingRoot(PAGE, after);
        if (ids.length === 0) break;
        // In a dry run nothing changes, so paging by id is what moves forward;
        // in a real run it also steps past the rows that were skipped.
        after = ids[ids.length - 1];

        for (const postId of ids) {
            const found = await rootOf(postId);
            if ('skip' in found) {
                skipped.push(`${postId}: ${found.skip}`);
                continue;
            }
            if (apply) await setReplyRootPostId(postId, found.root);
            written++;
            console.log(`${apply ? 'set' : 'would set'} ${postId} -> ${found.root}`);
        }
    }

    console.log(`${apply ? 'Wrote' : 'Would write'} ${written}; skipped ${skipped.length}.`);
    for (const line of skipped) console.log(`  skipped ${line}`);
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
