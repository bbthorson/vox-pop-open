import { closeNeonPool, getSql, isNeonConfigured } from '../src/lib/neon.js';
import { callAntiphonyJson } from '../src/lib/antiphony-client.js';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from '../src/lib/antiphony-post-view.js';
import { planOwnerBackfill } from '../src/lib/reply-followups-backfill.js';
import { applyOwnerBackfill, diffOwnerBackfill } from '../src/adapters/outbound/postgres/reply-followups-backfill.js';
import { antiphonyEnvProblem } from './lib/antiphony-env.js';

/**
 * Repair the reply follow-ups that Workers tore down before #1041.
 *
 * ```bash
 * # Dry run (the default): reads Antiphony and Postgres, prints what it would write.
 * ANTIPHONY_API_BASE_URL=https://api.antiphony.dev APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run backfill:reply-followups:prod -w @vox-pop/api
 *
 * # One account only:
 * OWNER_UID=… ANTIPHONY_API_BASE_URL=… APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run backfill:reply-followups:prod -w @vox-pop/api
 *
 * # Then for real:
 * APPLY=1 ANTIPHONY_API_BASE_URL=… APP_DID_SIGNING_KEY='<private JWK>' \
 *   npm run backfill:reply-followups:prod -w @vox-pop/api
 * ```
 *
 * `createReplyOrchestrated` (`lib/reply-creation.ts`) finishes each reply with
 * best-effort writes after the response is sent. Until #1041 (deployed
 * 2026-10-06 15:47 UTC) they were floating promises, which a Worker may cut off,
 * so for older replies any of these can be missing:
 *
 *   - the `people` row     → the replier is missing from Relationships
 *   - the prompt's counter → its reply count reads low
 *   - the root link        → prompt analytics skip the reply
 *   - the scoring mark     → the enrichment sweep never finds the reply
 *
 * For each account this reads every reply in threads the account's prompts
 * started — Antiphony's `rootAuthor` feed, the same read the inbox uses — and
 * rebuilds all four from it. The plan is in `lib/reply-followups-backfill.ts`
 * and the raise-only writes in
 * `adapters/outbound/postgres/reply-followups-backfill.ts`; both say why it is
 * safe to run against live traffic and to run twice.
 *
 * Replies newly marked for scoring are picked up by the next enrichment sweep
 * (every 30 minutes, 100 at a time). Owners not on Creator Pro move to `gated`
 * on that visit without a model call.
 */

const PAGE = 100;

async function listOwners(only: string | undefined): Promise<string[]> {
    if (only) return [only];
    const rows = (await getSql()`
        SELECT uid FROM users WHERE status <> 'deactivated' ORDER BY uid
    `) as { uid: string }[];
    return rows.map((r) => r.uid);
}

/** Every reply in threads `ownerUid`'s prompts started, all pages. */
async function readOwnerReplies(ownerUid: string): Promise<AntiphonyPostView[] | { error: string }> {
    const posts: AntiphonyPostView[] = [];
    let cursor: string | undefined;
    for (;;) {
        const qs = new URLSearchParams({ rootAuthor: ownerUid, limit: String(PAGE) });
        if (cursor) qs.set('cursor', cursor);
        const res = await callAntiphonyJson<{ items: unknown[]; nextCursor: string | null }>(
            null,
            'GET',
            `/api/v1/posts?${qs.toString()}`,
            { actingActor: ownerUid },
        );
        if (!res.ok || !res.data) return { error: `Antiphony ${res.status}` };

        for (const item of res.data.items) {
            const parsed = AntiphonyPostViewSchema.safeParse(item);
            // A post that fails validation cannot be attributed safely; leave it out.
            if (parsed.success) posts.push(parsed.data);
        }

        const next = res.data.nextCursor;
        // A repeated cursor would loop forever; treat it as the end.
        if (!next || next === cursor) break;
        cursor = next;
    }
    return posts;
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
    const owners = await listOwners(process.env.OWNER_UID?.trim() || undefined);
    console.log(`${owners.length} account(s). ${apply ? 'Writing.' : 'Dry run — set APPLY=1 to write.'}`);

    const totals = { missingPeople: 0, stalePeople: 0, lowPrompts: 0, missingRoots: 0, unmarked: 0 };
    const failed: string[] = [];

    for (const ownerUid of owners) {
        const posts = await readOwnerReplies(ownerUid);
        if ('error' in posts) {
            failed.push(`${ownerUid}: ${posts.error}`);
            continue;
        }
        if (posts.length === 0) continue;

        const plan = planOwnerBackfill(ownerUid, posts);
        const diff = await diffOwnerBackfill(plan);
        const changes =
            diff.missingPeople.length + diff.stalePeople.length + diff.lowPrompts.length +
            diff.missingRoots.length + diff.unmarked.length;

        console.log(
            `\n${ownerUid}: ${plan.replies.length} replies, ${plan.people.length} repliers, ${plan.prompts.length} prompts` +
                (changes === 0 ? ' — nothing to repair' : ''),
        );
        if (diff.missingPeople.length) console.log(`  missing from Relationships: ${diff.missingPeople.join(', ')}`);
        if (diff.stalePeople.length) console.log(`  undercounted repliers:      ${diff.stalePeople.join(', ')}`);
        for (const p of diff.lowPrompts) console.log(`  prompt ${p.rootPostId}: reply count ${p.stored} → ${p.counted}`);
        if (diff.missingRoots.length) console.log(`  replies missing a root link: ${diff.missingRoots.length}`);
        if (diff.unmarked.length) console.log(`  replies never queued for scoring: ${diff.unmarked.length}`);
        for (const s of plan.skipped) console.log(`  skipped ${s.postId}: ${s.reason}`);

        totals.missingPeople += diff.missingPeople.length;
        totals.stalePeople += diff.stalePeople.length;
        totals.lowPrompts += diff.lowPrompts.length;
        totals.missingRoots += diff.missingRoots.length;
        totals.unmarked += diff.unmarked.length;

        if (apply && changes > 0) await applyOwnerBackfill(plan);
    }

    console.log(`\n${apply ? 'Repaired' : 'Would repair'}:`);
    console.log(`  repliers added to Relationships: ${totals.missingPeople}`);
    console.log(`  repliers recounted:              ${totals.stalePeople}`);
    console.log(`  prompt reply counts raised:      ${totals.lowPrompts}`);
    console.log(`  root links filled:               ${totals.missingRoots}`);
    console.log(`  replies queued for scoring:      ${totals.unmarked}`);
    if (failed.length) {
        console.log(`\n${failed.length} account(s) could not be read and were left untouched:`);
        for (const line of failed) console.log(`  ${line}`);
        process.exitCode = 1;
    }
}

main()
    .catch((err) => {
        console.error(err);
        process.exitCode = 1;
    })
    .finally(() => closeNeonPool());
