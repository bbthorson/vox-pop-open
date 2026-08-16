import { getAdminDb } from '../src/lib/firebase-admin.js';
import { getSql, isNeonConfigured } from '../src/lib/neon.js';

/**
 * Copy the Wave 2 collections out of Firestore and into Postgres.
 *
 * ```bash
 * npm run backfill:wave2:prod -w @vox-pop/api -- --dry-run   # look, change nothing
 * npm run backfill:wave2:prod -w @vox-pop/api                # do it
 * ```
 *
 * Same shape and same rules as `backfill-wave1.ts`, which its header states in
 * full and which are not repeated here: it reads `DATABASE_URL` from Secret
 * Manager rather than the command line, it runs after `migrate` and before the
 * deploy, every write is an idempotent upsert, it deletes nothing from
 * Firestore, and it is a **pre-cutover tool** — re-running it after the switch
 * would overwrite rows written since with Firestore data that is by then stale.
 *
 * ## Three collections, not four
 *
 * `call-forwarding-dependencies.ts` has nothing here. It owns no storage: it
 * reads `connector_configs`, which Wave 1 already backfilled. See its binding's
 * header for the ownership finding.
 *
 * ## The one thing this backfill has to *decide*
 *
 * `enrichments/people/items/{viewerUid}_{targetUid}` has to be split back into
 * two columns, and a concatenated key cannot be split unambiguously — which is
 * the whole reason the Postgres table uses a real composite key. `splitPersonId`
 * below picks the first underscore and reports anything ambiguous rather than
 * guessing quietly. See the note on that function.
 */

const DRY_RUN = process.argv.includes('--dry-run');

/** Tally per table, printed at the end so a silent no-op is visible as one. */
const counts = new Map<string, number>();
function tally(table: string, n = 1): void {
    counts.set(table, (counts.get(table) ?? 0) + n);
}

/** Ids this run could not split confidently. Printed loudly at the end. */
const ambiguousIds: string[] = [];

/** Firestore `Timestamp` | `Date` | undefined → `Date` | null. */
function toDate(value: unknown): Date | null {
    if (value instanceof Date) return value;
    if (value && typeof value === 'object' && 'toDate' in value) {
        const d = (value as { toDate(): Date }).toDate();
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}

/** A string field, or null. Keeps `''` — it is a meaningful value for `displayName`. */
function str(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

/** A string array, or null. Non-string entries are dropped, not coerced. */
function strArray(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const out = value.filter((v): v is string => typeof v === 'string');
    return out.length > 0 ? out : null;
}

/**
 * `{viewerUid}_{targetUid}` → the two halves.
 *
 * Splits on the FIRST underscore, which is the exact inverse of
 * `personEnrichmentId` as long as no viewer uid contains one. Firebase uids are
 * alphanumeric so that holds, but "holds today" is not the same as "cannot be
 * wrong" — and an id carrying more than one underscore is precisely the case
 * where the old prefix-scan read path was already ambiguous.
 *
 * So: split, and record any id with more than one underscore for a human to
 * look at. It is still copied — refusing to migrate a row would lose data over
 * a naming worry — but it is copied *visibly*. This is the last moment the
 * ambiguity exists at all; after this the key is two columns.
 */
function splitPersonId(id: string): { viewerUid: string; targetUid: string } | null {
    const i = id.indexOf('_');
    if (i <= 0 || i === id.length - 1) return null;
    if (id.indexOf('_', i + 1) !== -1) ambiguousIds.push(id);
    return { viewerUid: id.slice(0, i), targetUid: id.slice(i + 1) };
}

/**
 * `enrichments/replies/items/{postId}` → `reply_enrichments`.
 *
 * Copied field by field rather than validated: the adapter validates on read
 * and treats an unusable row as absent, so a backfill that dropped rows it
 * disliked would be making a different decision than the running code, silently.
 * That is Wave 1's rule and it applies here with more force, because this is the
 * table carrying the AI blob — a dropped `aiSummary` is not recoverable by
 * re-running anything.
 */
async function backfillReplyEnrichments(): Promise<void> {
    const snap = await getAdminDb().collection('enrichments').doc('replies').collection('items').get();

    for (const doc of snap.docs) {
        const d = doc.data();
        tally('reply_enrichments');
        if (DRY_RUN) continue;

        await getSql()`
            INSERT INTO reply_enrichments (
                post_id, notes, ai_status, ai_error, ai_attempted_at, ai_summary, ai_labels,
                transcription, sentiment, energy_level, engagement_score, status, read_at
            )
            VALUES (
                ${doc.id},
                ${str(d.notes)},
                ${str(d.aiStatus)},
                ${str(d.aiError)},
                ${toDate(d.aiAttemptedAt)},
                ${str(d.aiSummary)},
                ${strArray(d.aiLabels)},
                ${str(d.transcription)},
                ${str(d.sentiment)},
                ${str(d.energyLevel)},
                ${typeof d.engagementScore === 'number' ? d.engagementScore : null},
                ${str(d.status)},
                ${toDate(d.readAt)}
            )
            ON CONFLICT (post_id) DO UPDATE
                SET notes            = EXCLUDED.notes,
                    ai_status        = EXCLUDED.ai_status,
                    ai_error         = EXCLUDED.ai_error,
                    ai_attempted_at  = EXCLUDED.ai_attempted_at,
                    ai_summary       = EXCLUDED.ai_summary,
                    ai_labels        = EXCLUDED.ai_labels,
                    transcription    = EXCLUDED.transcription,
                    sentiment        = EXCLUDED.sentiment,
                    energy_level     = EXCLUDED.energy_level,
                    engagement_score = EXCLUDED.engagement_score,
                    status           = EXCLUDED.status,
                    read_at          = EXCLUDED.read_at,
                    updated_at       = now()
        `;
    }
}

/** `enrichments/people/items/{viewerUid}_{targetUid}` → `person_enrichments`. */
async function backfillPersonEnrichments(): Promise<void> {
    const snap = await getAdminDb().collection('enrichments').doc('people').collection('items').get();

    for (const doc of snap.docs) {
        const key = splitPersonId(doc.id);
        if (!key) {
            // No usable separator at all — not ambiguous, just unsplittable.
            // Loud, because silently skipping a CRM row loses a creator's notes.
            console.error(`  SKIPPED enrichments/people/items/${doc.id} — cannot split into (viewer, target)`);
            tally('person_enrichments:skipped');
            continue;
        }

        const d = doc.data();
        tally('person_enrichments');
        if (DRY_RUN) continue;

        await getSql()`
            INSERT INTO person_enrichments
                (viewer_uid, target_uid, display_name, notes, tags, aliases, last_updated)
            VALUES (
                ${key.viewerUid},
                ${key.targetUid},
                ${str(d.displayName)},
                ${str(d.notes)},
                ${strArray(d.tags)},
                ${strArray(d.aliases)},
                ${toDate(d.lastUpdated)}
            )
            ON CONFLICT (viewer_uid, target_uid) DO UPDATE
                SET display_name = EXCLUDED.display_name,
                    notes        = EXCLUDED.notes,
                    tags         = EXCLUDED.tags,
                    aliases      = EXCLUDED.aliases,
                    last_updated = EXCLUDED.last_updated
        `;
    }
}

/**
 * `people/{ownerUid}/items/{personUid}` → `people`.
 *
 * `listDocuments()` on the owner level, not `get()`, for the reason Wave 1's
 * connector-config backfill gives: the owner documents are path-only — they
 * carry a subcollection and no fields — so a query returns nothing and `get()`
 * would report zero people for a project that has them.
 *
 * The Firebase binding's header says this projection needs no backfill because
 * it "starts empty and fills correctly from the first reply". That was written
 * when the projection was new. It has been maintained at write time ever since,
 * so by now it holds real rows and this copies them.
 *
 * `first_reply_at` and `last_reply_at` are NOT NULL in the schema, so a document
 * missing either is repaired rather than rejected: fall back to whichever one
 * exists, and only skip if neither does.
 */
async function backfillPeople(): Promise<void> {
    const owners = await getAdminDb().collection('people').listDocuments();

    for (const owner of owners) {
        const items = await owner.collection('items').get();
        for (const item of items.docs) {
            const d = item.data();
            const last = toDate(d.lastReplyAt) ?? (typeof d.lastReplyAt === 'string' ? new Date(d.lastReplyAt) : null);
            const first = toDate(d.firstReplyAt) ?? (typeof d.firstReplyAt === 'string' ? new Date(d.firstReplyAt) : null);
            // The projection stores ISO strings, so `toDate` misses them —
            // hence the string branch above. Guard against Invalid Date too.
            const lastOk = last && !Number.isNaN(last.getTime()) ? last : null;
            const firstOk = first && !Number.isNaN(first.getTime()) ? first : null;
            const resolvedLast = lastOk ?? firstOk;
            const resolvedFirst = firstOk ?? lastOk;

            if (!resolvedLast || !resolvedFirst) {
                console.error(`  SKIPPED people/${owner.id}/items/${item.id} — no usable timestamp`);
                tally('people:skipped');
                continue;
            }

            const totalReplies = typeof d.totalReplies === 'number' ? d.totalReplies : 0;

            tally('people');
            if (DRY_RUN) continue;
            await getSql()`
                INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at)
                VALUES (${owner.id}, ${item.id}, ${totalReplies}, ${resolvedFirst}, ${resolvedLast})
                ON CONFLICT (owner_uid, person_uid) DO UPDATE
                    SET total_replies  = EXCLUDED.total_replies,
                        first_reply_at = EXCLUDED.first_reply_at,
                        last_reply_at  = EXCLUDED.last_reply_at
            `;
        }
    }
}

async function main(): Promise<void> {
    if (!isNeonConfigured()) {
        console.error('DATABASE_URL is not set or is not a postgres:// URI. Nothing to back fill into.');
        process.exitCode = 1;
        return;
    }

    console.log(DRY_RUN ? '— dry run, nothing will be written —' : 'Backfilling Firestore → Postgres (Wave 2)…');

    await backfillReplyEnrichments();
    await backfillPersonEnrichments();
    await backfillPeople();

    console.log(DRY_RUN ? '\nWould write:' : '\nWrote:');
    if (counts.size === 0) {
        console.log('  (nothing — no source documents found)');
    }
    for (const [table, n] of [...counts].sort()) {
        console.log(`  ${table.padEnd(26)} ${n}`);
    }

    if (ambiguousIds.length > 0) {
        console.log(
            `\n${ambiguousIds.length} person-enrichment id(s) contained more than one underscore, ` +
                `so the (viewer, target) split is a guess:`,
        );
        for (const id of ambiguousIds) console.log(`  ${id}`);
        console.log('These were copied. Check them before the cutover — after it, the key is two columns.');
    }

    console.log('\nNow run: npm run verify:wave2:prod -w @vox-pop/api');
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
