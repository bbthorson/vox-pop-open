import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';

/**
 * What an organization holds in Vox Pop's own data (`specs/organizations.md`
 * § 4, migration 0023): its prompt index, its shared audience rollup, and its
 * shared notes and tags.
 *
 * Membership is NOT checked here. Every caller is a route that has already
 * asked `organizationService.getMemberRole`, or the reply path, which writes on
 * behalf of no viewer at all.
 */

// ---------------------------------------------------------------------------
// org_prompts — the index and the reverse pointer
// ---------------------------------------------------------------------------

/** Which org a prompt belongs to, and who posted it from the org account. */
export interface OrgPromptOwnership {
    orgId: string;
    authorUid: string;
}

/**
 * Record that `postId` was created from `orgId`'s account. Idempotent: a retry
 * of the same create (same post id) is a no-op rather than an error, and the
 * first org recorded for a post wins.
 */
export async function recordOrgPrompt(input: { orgId: string; postId: string; authorUid: string }): Promise<void> {
    await getSql()`
        INSERT INTO org_prompts (post_id, org_id, author_uid)
        VALUES (${input.postId}, ${input.orgId}, ${input.authorUid})
        ON CONFLICT (post_id) DO NOTHING
    `;
}

const OwnershipRowSchema = z.object({ post_id: z.string(), org_id: z.string(), author_uid: z.string() });

/**
 * The reverse pointer for many prompts at once. Prompts that belong to no org
 * are absent from the map, which is the common case.
 */
export async function getOrgPromptOwnerships(postIds: string[]): Promise<Map<string, OrgPromptOwnership>> {
    const result = new Map<string, OrgPromptOwnership>();
    const uniqueIds = [...new Set(postIds)];
    if (uniqueIds.length === 0) return result;
    const rows = parseRows(OwnershipRowSchema, await getSql()`
        SELECT post_id, org_id, author_uid
        FROM org_prompts
        WHERE post_id = ANY(${uniqueIds}::text[])
    `);
    for (const row of rows) result.set(row.post_id, { orgId: row.org_id, authorUid: row.author_uid });
    return result;
}

/** {@link getOrgPromptOwnerships} for one prompt: one point read. */
export async function getOrgPromptOwnership(postId: string): Promise<OrgPromptOwnership | null> {
    return (await getOrgPromptOwnerships([postId])).get(postId) ?? null;
}

const IndexRowSchema = z.object({ post_id: z.string(), author_uid: z.string(), created_at: sqlDate });

/** One page of an org's prompts, newest first, before hydration. */
export interface OrgPromptPage {
    items: { postId: string; authorUid: string; createdAt: Date }[];
    nextCursor: string | null;
}

/**
 * The cursor is the last row's `created_at` and `post_id`, so two prompts
 * created in the same microsecond still page in a stable order. Opaque to
 * clients; an unreadable one starts from the top rather than failing.
 */
function encodeCursor(createdAt: Date, postId: string): string {
    return Buffer.from(JSON.stringify([createdAt.toISOString(), postId])).toString('base64url');
}

function decodeCursor(cursor: string | undefined): { createdAt: Date; postId: string } | null {
    if (!cursor) return null;
    try {
        const parsed = z
            .tuple([z.iso.datetime(), z.string()])
            .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
        return { createdAt: new Date(parsed[0]), postId: parsed[1] };
    } catch {
        return null;
    }
}

export async function listOrgPrompts(orgId: string, limit: number, cursor?: string): Promise<OrgPromptPage> {
    const after = decodeCursor(cursor);
    const sql = getSql();
    // One more than asked for, so "is there a next page" is known exactly.
    const rows = parseRows(
        IndexRowSchema,
        after
            ? await sql`
                SELECT post_id, author_uid, created_at
                FROM org_prompts
                WHERE org_id = ${orgId}
                  AND (created_at, post_id) < (${after.createdAt}, ${after.postId})
                ORDER BY created_at DESC, post_id DESC
                LIMIT ${limit + 1}
            `
            : await sql`
                SELECT post_id, author_uid, created_at
                FROM org_prompts
                WHERE org_id = ${orgId}
                ORDER BY created_at DESC, post_id DESC
                LIMIT ${limit + 1}
            `,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
        items: page.map((r) => ({ postId: r.post_id, authorUid: r.author_uid, createdAt: r.created_at })),
        nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last.post_id) : null,
    };
}

/** Drop index rows for prompts Antiphony no longer has (§ 7: "drop and prune"). */
export async function deleteOrgPrompts(postIds: string[]): Promise<void> {
    const uniqueIds = [...new Set(postIds)];
    if (uniqueIds.length === 0) return;
    await getSql()`DELETE FROM org_prompts WHERE post_id = ANY(${uniqueIds}::text[])`;
}

// ---------------------------------------------------------------------------
// org_people — the shared audience rollup
// ---------------------------------------------------------------------------

/**
 * Count one reply from `personUid` to a prompt `memberUid` posted for `orgId`.
 *
 * One statement, for the reason `recordPersonReply` is one: two concurrent
 * replies cannot both read 4 and write 5. The per-member count is a jsonb
 * increment inside the same upsert.
 */
export async function recordOrgPersonReply(input: {
    orgId: string;
    personUid: string;
    memberUid: string;
    at: Date;
}): Promise<void> {
    const { orgId, personUid, memberUid, at } = input;
    await getSql()`
        INSERT INTO org_people (org_id, person_uid, total_replies, first_reply_at, last_reply_at, member_counts)
        VALUES (${orgId}, ${personUid}, 1, ${at}, ${at}, jsonb_build_object(${memberUid}::text, 1))
        ON CONFLICT (org_id, person_uid) DO UPDATE
            SET total_replies = org_people.total_replies + 1,
                last_reply_at = EXCLUDED.last_reply_at,
                member_counts = jsonb_set(
                    org_people.member_counts,
                    ARRAY[${memberUid}::text],
                    to_jsonb(COALESCE((org_people.member_counts ->> ${memberUid}::text)::int, 0) + 1)
                )
    `;
}

/** One person in an org's audience, before profile hydration. */
export interface OrgPersonRollup {
    personUid: string;
    totalReplies: number;
    firstReplyAt: string;
    lastReplyAt: string;
    /** Replies to each member's prompts, keyed by member uid. */
    memberCounts: Record<string, number>;
}

const OrgPeopleRowSchema = z.object({
    person_uid: z.string(),
    total_replies: sqlNumber,
    first_reply_at: sqlDate,
    last_reply_at: sqlDate,
    member_counts: z.record(z.string(), sqlNumber),
});

/**
 * An org's audience, most recently active first. Capped like the personal
 * `listPeople`, and for the same reason: there is no cursor yet.
 */
export async function listOrgPeople(orgId: string, limit = 200): Promise<OrgPersonRollup[]> {
    const rows = parseRows(OrgPeopleRowSchema, await getSql()`
        SELECT person_uid, total_replies, first_reply_at, last_reply_at, member_counts
        FROM org_people
        WHERE org_id = ${orgId}
        ORDER BY last_reply_at DESC
        LIMIT ${limit}
    `);
    return rows.map((r) => ({
        personUid: r.person_uid,
        totalReplies: r.total_replies,
        firstReplyAt: r.first_reply_at.toISOString(),
        lastReplyAt: r.last_reply_at.toISOString(),
        memberCounts: r.member_counts,
    }));
}

// ---------------------------------------------------------------------------
// org_person_enrichments — shared notes and tags
// ---------------------------------------------------------------------------

/** An org's notes and tags about one person. */
export interface OrgPersonNotes {
    notes: string;
    tags: string[];
    /** Who wrote last, and when. Absent until someone has written. */
    updatedBy?: string;
    lastUpdated?: Date;
}

const OrgNotesRowSchema = z.object({
    notes: z.string().nullable(),
    tags: z.array(z.string()).nullable(),
    updated_by: z.string(),
    last_updated: sqlDate,
});

/** Empty defaults rather than null when nobody has written: the UI relies on it, as for personal notes. */
export async function getOrgPersonNotes(orgId: string, targetUid: string): Promise<OrgPersonNotes> {
    const [row] = parseRows(OrgNotesRowSchema, await getSql()`
        SELECT notes, tags, updated_by, last_updated
        FROM org_person_enrichments
        WHERE org_id = ${orgId} AND target_uid = ${targetUid}
    `);
    if (!row) return { notes: '', tags: [] };
    return {
        notes: row.notes ?? '',
        tags: row.tags ?? [],
        updatedBy: row.updated_by,
        lastUpdated: row.last_updated,
    };
}

/**
 * Merge-write, like the personal notes route: a field left out keeps its
 * value, so the notes autosave and the tag editor write independently. Every
 * write stamps the writer, last write wins.
 */
export async function setOrgPersonNotes(
    orgId: string,
    targetUid: string,
    update: { notes?: string; tags?: string[] },
    by: string,
): Promise<void> {
    const hasNotes = update.notes !== undefined;
    const hasTags = update.tags !== undefined;
    await getSql()`
        INSERT INTO org_person_enrichments (org_id, target_uid, notes, tags, updated_by, last_updated)
        VALUES (${orgId}, ${targetUid}, ${update.notes ?? null}, ${update.tags ?? null}::text[], ${by}, now())
        ON CONFLICT (org_id, target_uid) DO UPDATE SET
            notes        = CASE WHEN ${hasNotes} THEN EXCLUDED.notes ELSE org_person_enrichments.notes END,
            tags         = CASE WHEN ${hasTags}  THEN EXCLUDED.tags  ELSE org_person_enrichments.tags  END,
            updated_by   = EXCLUDED.updated_by,
            last_updated = now()
    `;
}
