import { PersonEnrichmentRecordSchema, type PersonEnrichmentRecord } from 'shared/types/records';
import { personEnrichmentId } from '@vox-pop/hosted/services/person-enrichments';
import type {
    PersonEnrichmentsDependencies,
    PersonEnrichmentUpdate,
} from '@vox-pop/hosted/ports/person-enrichments-dependencies';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { sqlDate } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * Postgres `PersonEnrichmentsDependencies` binding — the Postgres half of
 * `adapters/outbound/firebase/person-enrichments-dependencies.ts`.
 *
 * Firestore stored these at `enrichments/people/items/{viewerUid}_{targetUid}`;
 * here the pair is a real `PRIMARY KEY (viewer_uid, target_uid)`.
 *
 * ## Why that is a fix and not a tidy-up
 *
 * `listViewerEnrichments` was a prefix scan over the concatenated document id,
 * and prefix matching cannot distinguish the separator from a uid character: a
 * viewer `alice` matches every id beginning `alice_`, which includes every
 * document owned by a viewer named `alice_bob`. Alice would read Alice-Bob's
 * private CRM notes. Firebase uids are alphanumeric, which is the only reason
 * this never fired — and `targetUidFromId` already hedged against underscored
 * uids, so the risk was recognised at the time.
 *
 * `WHERE viewer_uid = $1` cannot have that bug. Per-viewer isolation stops
 * depending on which characters a uid happens to contain. See `migrations/0002`.
 *
 * The record's `id` stays the concatenated string, rebuilt by the row mapper
 * below via the same `personEnrichmentId` the Firebase binding used to key on —
 * so `PersonEnrichmentRecordSchema` and every caller of `targetUidFromId` are
 * untouched. The composite key is a storage fact, not a contract change.
 */

/** The stored row. Every read selects exactly these columns. */
const EnrichmentRowSchema = z.object({
    viewer_uid: z.string(),
    target_uid: z.string(),
    display_name: z.string().nullable(),
    notes: z.string().nullable(),
    tags: z.array(z.string()).nullable(),
    aliases: z.array(z.string()).nullable(),
    last_updated: sqlDate.nullable(),
});
type EnrichmentRow = z.infer<typeof EnrichmentRowSchema>;

/**
 * Row → record. NULLs become `undefined`, which is the record's vocabulary for
 * absence — every field but `id` is `.optional()` and none is `.nullable()`, so
 * passing a literal null would fail validation and read as drift.
 */
function rowToRecord(row: EnrichmentRow): unknown {
    return {
        id: personEnrichmentId(row.viewer_uid, row.target_uid),
        displayName: row.display_name ?? undefined,
        notes: row.notes ?? undefined,
        tags: row.tags ?? undefined,
        aliases: row.aliases ?? undefined,
        lastUpdated: row.last_updated ?? undefined,
    };
}

/** Validate a row into a record. Null on drift, logged — never thrown. */
function parseRow(raw: unknown): PersonEnrichmentRecord | null {
    const rowParse = EnrichmentRowSchema.safeParse(raw);
    if (!rowParse.success) {
        logger.error({ issues: rowParse.error.format() }, '[person-enrichments] row failed validation');
        return null;
    }
    const row = rowParse.data;
    const parsed = PersonEnrichmentRecordSchema.safeParse(rowToRecord(row));
    if (!parsed.success) {
        logger.error(
            { issues: parsed.error.format(), viewerUid: row.viewer_uid, targetUid: row.target_uid },
            '[person-enrichments] schema validation failed',
        );
        return null;
    }
    return parsed.data;
}

export const postgresPersonEnrichmentsDependencies: PersonEnrichmentsDependencies = {
    async getEnrichment(viewerUid: string, targetUid: string): Promise<PersonEnrichmentRecord | null> {
        const rows: unknown[] = await getSql()`
            SELECT viewer_uid, target_uid, display_name, notes, tags, aliases, last_updated
            FROM person_enrichments
            WHERE viewer_uid = ${viewerUid} AND target_uid = ${targetUid}
        `;
        const row = rows[0];
        return row ? parseRow(row) : null;
    },

    /**
     * Merge-write notes / tags / label, upserting, and stamp `last_updated`.
     *
     * Partial in the same three-state sense as the reply enrichment above,
     * minus the clearing case: `PersonEnrichmentUpdate` declares its three
     * fields as `?:` and not nullable, so a field is either provided or absent
     * and there is no null to translate. `''` is a *value* here — it is how the
     * viewer clears their own label — which is why the presence test is on the
     * jsonb key and never on falsiness, exactly as the Firebase binding
     * guarded on `!== undefined` rather than on truthiness.
     *
     * `aliases` is deliberately not settable through this path; it has its own
     * append-only method below.
     */
    async setEnrichment(
        viewerUid: string,
        targetUid: string,
        update: PersonEnrichmentUpdate,
    ): Promise<void> {
        await getSql()`
            WITH p AS (SELECT ${JSON.stringify(update)}::jsonb AS patch)
            INSERT INTO person_enrichments (viewer_uid, target_uid, display_name, notes, tags, last_updated)
            SELECT ${viewerUid},
                   ${targetUid},
                   patch ->> 'displayName',
                   patch ->> 'notes',
                   CASE WHEN jsonb_typeof(patch -> 'tags') = 'array'
                        THEN ARRAY(SELECT jsonb_array_elements_text(patch -> 'tags'))
                        ELSE NULL END,
                   now()
            FROM p
            ON CONFLICT (viewer_uid, target_uid) DO UPDATE SET
                display_name = CASE WHEN (SELECT patch FROM p) ? 'displayName' THEN EXCLUDED.display_name ELSE person_enrichments.display_name END,
                notes        = CASE WHEN (SELECT patch FROM p) ? 'notes'       THEN EXCLUDED.notes        ELSE person_enrichments.notes        END,
                tags         = CASE WHEN (SELECT patch FROM p) ? 'tags'        THEN EXCLUDED.tags         ELSE person_enrichments.tags         END,
                last_updated = now()
        `;
    },

    /**
     * Append a scheme-prefixed identifier to the primary person's alias set.
     *
     * Firestore had `FieldValue.arrayUnion`, which dedups server-side. The
     * Postgres spelling is the `array_append`-guarded-by-membership below: the
     * `WHERE NOT (… @> ARRAY[alias])` in the CASE keeps it idempotent, so
     * declaring the same merge twice is a no-op rather than a growing array.
     *
     * Upserts, because a viewer may have no prior enrichment for this primary —
     * the identity merge is often the first thing they do with a person.
     */
    async appendAlias(viewerUid: string, primaryUid: string, alias: string): Promise<void> {
        await getSql()`
            INSERT INTO person_enrichments (viewer_uid, target_uid, aliases, last_updated)
            VALUES (${viewerUid}, ${primaryUid}, ARRAY[${alias}]::text[], now())
            ON CONFLICT (viewer_uid, target_uid) DO UPDATE SET
                aliases = CASE
                    WHEN person_enrichments.aliases IS NULL THEN ARRAY[${alias}]::text[]
                    WHEN person_enrichments.aliases @> ARRAY[${alias}]::text[] THEN person_enrichments.aliases
                    ELSE array_append(person_enrichments.aliases, ${alias})
                END,
                last_updated = now()
        `;
    },

    /**
     * Every enrichment this viewer owns, used to build the merge-map.
     *
     * The prefix scan is gone; this is the leading column of the primary key,
     * so it is an index scan and it cannot reach another viewer's rows.
     */
    async listViewerEnrichments(viewerUid: string): Promise<PersonEnrichmentRecord[]> {
        const rows: unknown[] = await getSql()`
            SELECT viewer_uid, target_uid, display_name, notes, tags, aliases, last_updated
            FROM person_enrichments
            WHERE viewer_uid = ${viewerUid}
        `;

        return rows.map(parseRow).filter((r): r is PersonEnrichmentRecord => r !== null);
    },
};
