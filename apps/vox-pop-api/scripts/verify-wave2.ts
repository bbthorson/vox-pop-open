import { getSql, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import {
    selectedStore,
    replyAppEnrichmentService,
    personEnrichmentsService,
    callForwardingService,
    listPeople,
} from '../src/lib/ports/bindings.js';

/**
 * Read the Wave 2 backfill back **through the adapters**, not through SQL.
 *
 * ```bash
 * npm run verify:wave2:prod -w @vox-pop/api
 * ```
 *
 * ## Why this exists, and why it matters more than Wave 1's
 *
 * `verify-wave1.ts` makes the general argument: the backfill reports what it
 * *attempted*, and this reports what the BFF can actually serve. Three things
 * can be true at once — every insert succeeded, every row is present, every read
 * returns null — and the gap between the two claims is where a migration hides
 * its damage. Wave 1 found exactly that risk in `connector_configs.status`.
 *
 * Wave 2 has two failure modes of its own, and both are quiet:
 *
 *  1. **`reply_enrichments` carries the AI blob.** Notes a creator typed,
 *     transcripts, sentiment. `getEnrichment` logs and returns null on a schema
 *     mismatch — so a whole column read as absent looks, from the outside,
 *     exactly like a reply nobody has annotated. Nothing 500s. The inbox just
 *     quietly loses its enrichment, and Firestore still holds the only copy.
 *  2. **`person_enrichments` has a key this backfill had to reconstruct.** The
 *     `{viewer}_{target}` id was split on the first underscore. If that split
 *     went wrong the row still inserts, still validates, and is simply filed
 *     under the wrong pair — so it is invisible to the viewer who wrote it and
 *     visible to nobody. A row count cannot see this; reading back by
 *     (viewer, target) can.
 *
 * So the checks below do not merely count rows: they read every enrichment back
 * by its key and assert the round trip. Everything here is a read. It writes
 * nothing and is safe to run repeatedly.
 */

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

    // If this says `firebase`, everything below would silently verify the wrong
    // store — so it is asserted first rather than assumed.
    const store = selectedStore();
    console.log(`Selected store: ${store}\n`);
    if (store !== 'postgres') {
        console.error('Expected the Postgres bindings to be selected. Aborting.');
        process.exitCode = 1;
        return;
    }

    const sql = getSql();

    console.log('Row counts:');
    for (const table of ['reply_enrichments', 'person_enrichments', 'people']) {
        // Table names come from the literal list above, never from input.
        const rows = (await sql.query(`SELECT count(*)::int AS n FROM ${table}`)) as { n: number }[];
        console.log(`  ${table.padEnd(22)} ${rows[0]?.n ?? 0}`);
    }

    console.log('\nReads through the adapters:');

    // --- reply_enrichments: every row, by key, through the service ---
    //
    // Every row rather than a sample. At this data volume the whole table is a
    // few dozen rows, and "we checked one and it was fine" is not a claim worth
    // making about a table whose failure mode is per-row schema drift.
    const replyRows = (await sql`SELECT post_id FROM reply_enrichments`) as { post_id: string }[];
    if (replyRows.length === 0) {
        console.log('  --   reply_enrichments             (no rows to read back)');
    } else {
        const postIds = replyRows.map((r) => r.post_id);
        // The batched path is what a thread view actually calls, so it is what
        // gets verified — a working point read would not prove `= ANY(…)` works.
        const batch = await replyAppEnrichmentService.getForThread(postIds);
        check(
            'getForThread',
            batch.size === postIds.length,
            `${batch.size}/${postIds.length} rows readable` +
                (batch.size === postIds.length
                    ? ''
                    : ' — the missing ones failed schema validation, see the logged errors above'),
        );

        // Spot-report what actually came back, so a row that reads as an empty
        // shell rather than as its contents is visible rather than merely
        // counted. An enrichment with no fields at all is the shape a botched
        // column mapping produces.
        let empty = 0;
        for (const [postId, record] of batch) {
            const fields = Object.entries(record).filter(
                ([k, v]) => k !== 'id' && v !== undefined && v !== null,
            );
            if (fields.length === 0) {
                empty++;
                console.log(`       ${postId} read back with NO fields set`);
            }
        }
        check('reply enrichments non-empty', empty === 0, `${batch.size - empty}/${batch.size} carry data`);

        // And the AI sweep's queue ordering, which is the one query with a
        // contract beyond "returns the row".
        const pending = await replyAppEnrichmentService.listByAiStatus('pending', 5);
        console.log(`  --   listByAiStatus(pending)       ${pending.length} queued`);
    }

    // --- person_enrichments: read back by the reconstructed key ---
    //
    // Note what this compares against, and why it is not a null check.
    // `getNotes` returns empty defaults (`{notes:'', tags:[], displayName:''}`)
    // for a row that isn't there — the UI depends on that — so "did it return
    // something" is true whether or not the migration worked. The assertion has
    // to be that what comes back MATCHES WHAT IS STORED, which is what makes a
    // row filed under the wrong (viewer, target) detectable at all.
    const personRows = (await sql`
        SELECT viewer_uid, target_uid, display_name, notes, tags, aliases
        FROM person_enrichments
    `) as {
        viewer_uid: string;
        target_uid: string;
        display_name: string | null;
        notes: string | null;
        tags: string[] | null;
        aliases: string[] | null;
    }[];
    if (personRows.length === 0) {
        console.log('  --   person_enrichments            (no rows to read back)');
    }
    for (const row of personRows) {
        const read = await personEnrichmentsService.getNotes(row.viewer_uid, row.target_uid);
        const matches =
            read.notes === (row.notes ?? '') &&
            read.displayName === (row.display_name ?? '') &&
            read.tags.length === (row.tags?.length ?? 0);
        check(
            'getNotes round trip',
            matches,
            matches
                ? `${row.viewer_uid}/${row.target_uid}: notes=${read.notes ? 'set' : 'none'} ` +
                      `tags=${read.tags.length} label=${read.displayName ? 'set' : 'none'}`
                : `${row.viewer_uid}/${row.target_uid} read back DIFFERENT from stored — ` +
                      `wrong key split, or a column mapping is off ` +
                      `(stored notes=${row.notes ? 'set' : 'none'}, read notes=${read.notes ? 'set' : 'none'})`,
        );
    }

    // And that a viewer's list finds their own rows — the query that replaced
    // the prefix scan. Asserted on the alias map's contents rather than on it
    // merely existing: an empty object is what a wrong `viewer_uid` produces.
    const viewers = [...new Set(personRows.map((r) => r.viewer_uid))];
    for (const viewer of viewers) {
        const withAliases = personRows.filter(
            (r) => r.viewer_uid === viewer && (r.aliases?.length ?? 0) > 0,
        );
        const map = await personEnrichmentsService.getMergeMap(viewer);
        check(
            'getMergeMap',
            Object.keys(map).length === withAliases.length,
            `${viewer}: ${Object.keys(map).length}/${withAliases.length} merged people` +
                (withAliases.length === 0 ? ' (none stored — vacuously ok)' : ''),
        );
    }

    // --- people: the audience list, per owner ---
    const ownerRows = (await sql`SELECT DISTINCT owner_uid FROM people`) as { owner_uid: string }[];
    if (ownerRows.length === 0) {
        console.log('  --   people                        (no rows to read back)');
    }
    for (const { owner_uid } of ownerRows) {
        const people = await listPeople(owner_uid);
        const stored = (
            (await sql`SELECT count(*)::int AS n FROM people WHERE owner_uid = ${owner_uid}`) as {
                n: number;
            }[]
        )[0]?.n;
        check(
            'listPeople',
            people.length === stored,
            `${owner_uid}: ${people.length}/${stored} — ` +
                people.map((p) => `${p.personUid}×${p.totalReplies}`).join(', '),
        );
        // Ordering is the contract the UI depends on.
        const sorted = [...people].sort((a, b) => b.lastReplyAt.localeCompare(a.lastReplyAt));
        check(
            'listPeople ordering',
            JSON.stringify(people.map((p) => p.personUid)) ===
                JSON.stringify(sorted.map((p) => p.personUid)),
            'most-recently-active first',
        );
    }

    // --- call-forwarding: reads Wave 1's table, so verify it still resolves ---
    //
    // Nothing was backfilled for this adapter, which is exactly why it is worth
    // a check: its data moved in Wave 1 and its *queries* are new. A telephony
    // config that no longer resolves means an inbound call reaches nobody, and
    // the failure is silent until someone dials the number.
    const telephony = (await sql`
        SELECT owner_id,
               settings ->> 'phoneNumber'  AS phone,
               settings ->> 'voxpopNumber' AS voxpop
        FROM connector_configs
        WHERE connector_type = 'telephony'
    `) as { owner_id: string; phone: string | null; voxpop: string | null }[];

    if (telephony.length === 0) {
        console.log('  --   call-forwarding               (no telephony configs)');
    }
    for (const row of telephony) {
        if (row.phone) {
            const uid = await callForwardingService.findUidByPhoneNumber(row.phone);
            check(
                'findUidByPhoneNumber',
                uid === row.owner_id,
                uid === row.owner_id
                    ? `${row.phone} → ${uid}`
                    : `${row.phone} → ${uid ?? 'null'}, expected ${row.owner_id} ` +
                      '(unverified or disabled configs correctly return null — check the row before treating this as a failure)',
            );
        }
        if (row.voxpop) {
            const uid = await callForwardingService.findUidByDedicatedNumber(row.voxpop);
            check(
                'findUidByDedicatedNumber',
                uid === row.owner_id,
                uid === row.owner_id
                    ? `${row.voxpop} → ${uid}`
                    : `${row.voxpop} → ${uid ?? 'null'}, expected ${row.owner_id} ` +
                      '(a free-tier or unverified config correctly returns null)',
            );
        }
    }

    console.log(
        failures === 0
            ? '\nAll adapter reads succeeded.'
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
