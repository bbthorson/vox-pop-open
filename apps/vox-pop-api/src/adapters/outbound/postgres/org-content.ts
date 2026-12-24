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
    /** Present when the prompt lives on the org's Atmosphere Group host (Phase 6 M2). */
    groupDid?: string;
    remoteUri?: string;
    remoteCid?: string;
    replySpaceUri?: string;
}

/**
 * Record that `postId` was created from `orgId`'s account. Idempotent: a retry
 * of the same create (same post id) is a no-op rather than an error, and the
 * first org recorded for a post wins.
 */
export async function recordOrgPrompt(input: {
    orgId: string;
    postId: string;
    authorUid: string;
    groupDid?: string;
    remoteUri?: string;
    remoteCid?: string;
    replySpaceUri?: string;
}): Promise<void> {
    await getSql()`
        INSERT INTO org_prompts (post_id, org_id, author_uid, group_did, remote_uri, remote_cid, reply_space_uri)
        VALUES (
            ${input.postId},
            ${input.orgId},
            ${input.authorUid},
            ${input.groupDid ?? null},
            ${input.remoteUri ?? null},
            ${input.remoteCid ?? null},
            ${input.replySpaceUri ?? null}
        )
        ON CONFLICT (post_id) DO NOTHING
    `;
}

export async function setOrgPromptReplySpaceUri(postId: string, replySpaceUri: string): Promise<void> {
    await getSql()`
        UPDATE org_prompts
        SET reply_space_uri = ${replySpaceUri}
        WHERE post_id = ${postId}
    `;
}

const OwnershipRowSchema = z.object({
    post_id: z.string(),
    org_id: z.string(),
    author_uid: z.string(),
    group_did: z.string().nullable(),
    remote_uri: z.string().nullable(),
    remote_cid: z.string().nullable(),
    reply_space_uri: z.string().nullable(),
});

/**
 * The reverse pointer for many prompts at once. Prompts that belong to no org
 * are absent from the map, which is the common case.
 */
export async function getOrgPromptOwnerships(postIds: string[]): Promise<Map<string, OrgPromptOwnership>> {
    const result = new Map<string, OrgPromptOwnership>();
    const uniqueIds = [...new Set(postIds)];
    if (uniqueIds.length === 0) return result;
    const rows = parseRows(OwnershipRowSchema, await getSql()`
        SELECT post_id, org_id, author_uid, group_did, remote_uri, remote_cid, reply_space_uri
        FROM org_prompts
        WHERE post_id = ANY(${uniqueIds}::text[])
    `);
    for (const row of rows) {
        result.set(row.post_id, {
            orgId: row.org_id,
            authorUid: row.author_uid,
            ...(row.group_did ? { groupDid: row.group_did } : {}),
            ...(row.remote_uri ? { remoteUri: row.remote_uri } : {}),
            ...(row.remote_cid ? { remoteCid: row.remote_cid } : {}),
            ...(row.reply_space_uri ? { replySpaceUri: row.reply_space_uri } : {}),
        });
    }
    return result;
}

/** {@link getOrgPromptOwnerships} for one prompt: one point read. */
export async function getOrgPromptOwnership(postId: string): Promise<OrgPromptOwnership | null> {
    return (await getOrgPromptOwnerships([postId])).get(postId) ?? null;
}

const IndexRowSchema = z.object({
    post_id: z.string(),
    author_uid: z.string(),
    created_at: sqlDate,
    group_did: z.string().nullable(),
    remote_uri: z.string().nullable(),
    remote_cid: z.string().nullable(),
    reply_space_uri: z.string().nullable(),
});

/** One page of an org's prompts, newest first, before hydration. */
export interface OrgPromptPage {
    items: {
        postId: string;
        authorUid: string;
        createdAt: Date;
        groupDid?: string;
        remoteUri?: string;
        remoteCid?: string;
        replySpaceUri?: string;
    }[];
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
                SELECT post_id, author_uid, created_at, group_did, remote_uri, remote_cid, reply_space_uri
                FROM org_prompts
                WHERE org_id = ${orgId}
                  AND (created_at, post_id) < (${after.createdAt}, ${after.postId})
                ORDER BY created_at DESC, post_id DESC
                LIMIT ${limit + 1}
            `
            : await sql`
                SELECT post_id, author_uid, created_at, group_did, remote_uri, remote_cid, reply_space_uri
                FROM org_prompts
                WHERE org_id = ${orgId}
                ORDER BY created_at DESC, post_id DESC
                LIMIT ${limit + 1}
            `,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
        items: page.map((r) => ({
            postId: r.post_id,
            authorUid: r.author_uid,
            createdAt: r.created_at,
            ...(r.group_did ? { groupDid: r.group_did } : {}),
            ...(r.remote_uri ? { remoteUri: r.remote_uri } : {}),
            ...(r.remote_cid ? { remoteCid: r.remote_cid } : {}),
            ...(r.reply_space_uri ? { replySpaceUri: r.reply_space_uri } : {}),
        })),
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

// ---------------------------------------------------------------------------
// org_prompt_follows — who follows which org prompt (migration 0024)
// ---------------------------------------------------------------------------

/**
 * Follow or unfollow an org prompt. Idempotent both ways. Following grants
 * nothing (hearing is membership, `specs/organizations.md` § 3); the caller
 * has checked the member belongs to the prompt's org.
 */
export async function setOrgPromptFollow(postId: string, uid: string, following: boolean): Promise<void> {
    if (following) {
        await getSql()`
            INSERT INTO org_prompt_follows (post_id, uid) VALUES (${postId}, ${uid})
            ON CONFLICT (post_id, uid) DO NOTHING
        `;
    } else {
        await getSql()`DELETE FROM org_prompt_follows WHERE post_id = ${postId} AND uid = ${uid}`;
    }
}

const FollowedRowSchema = z.object({ post_id: z.string() });

/** Which of `postIds` this member follows: one read for a page of the org's prompts. */
export async function getFollowedOrgPromptIds(uid: string, postIds: string[]): Promise<Set<string>> {
    const uniqueIds = [...new Set(postIds)];
    if (uniqueIds.length === 0) return new Set();
    const rows = parseRows(FollowedRowSchema, await getSql()`
        SELECT post_id FROM org_prompt_follows
        WHERE uid = ${uid} AND post_id = ANY(${uniqueIds}::text[])
    `);
    return new Set(rows.map((r) => r.post_id));
}

const FollowerRowSchema = z.object({ uid: z.string() });

/**
 * A prompt's followers who are still members of its org. The join is the
 * filter: a follow left behind by someone who has left is ignored, not
 * deleted (migration 0024).
 */
export async function listOrgPromptFollowers(postId: string): Promise<string[]> {
    const rows = parseRows(FollowerRowSchema, await getSql()`
        SELECT f.uid
        FROM org_prompt_follows f
        JOIN org_prompts p ON p.post_id = f.post_id
        JOIN organization_members m ON m.org_id = p.org_id AND m.uid = f.uid
        WHERE f.post_id = ${postId}
        ORDER BY f.created_at
    `);
    return rows.map((r) => r.uid);
}

// ---------------------------------------------------------------------------
// org_settings — the org's own switches (migration 0024)
// ---------------------------------------------------------------------------

export interface OrgSettings {
    /** Whether an org prompt may be unlisted (§ 3, "Unlisting org prompts"). Off by default. */
    allowMemberUnlisting: boolean;
}

const DEFAULT_ORG_SETTINGS: OrgSettings = { allowMemberUnlisting: false };

const OrgSettingsRowSchema = z.object({ allow_member_unlisting: z.boolean() });

/** The org's settings, every default when it has never written any. */
export async function getOrgSettings(orgId: string): Promise<OrgSettings> {
    const [row] = parseRows(OrgSettingsRowSchema, await getSql()`
        SELECT allow_member_unlisting FROM org_settings WHERE org_id = ${orgId}
    `);
    return row ? { allowMemberUnlisting: row.allow_member_unlisting } : { ...DEFAULT_ORG_SETTINGS };
}

/** Merge-write: a field left out keeps its value. Returns the settings as stored. */
export async function setOrgSettings(orgId: string, update: Partial<OrgSettings>, by: string): Promise<OrgSettings> {
    const hasUnlisting = update.allowMemberUnlisting !== undefined;
    const [row] = parseRows(OrgSettingsRowSchema, await getSql()`
        INSERT INTO org_settings (org_id, allow_member_unlisting, updated_by, updated_at)
        VALUES (${orgId}, ${update.allowMemberUnlisting ?? DEFAULT_ORG_SETTINGS.allowMemberUnlisting}, ${by}, now())
        ON CONFLICT (org_id) DO UPDATE SET
            allow_member_unlisting = CASE WHEN ${hasUnlisting} THEN EXCLUDED.allow_member_unlisting
                                          ELSE org_settings.allow_member_unlisting END,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()
        RETURNING allow_member_unlisting
    `);
    if (!row) throw new Error('org_settings upsert returned no row');
    return { allowMemberUnlisting: row.allow_member_unlisting };
}

// ---------------------------------------------------------------------------
// org_remote_replies — attribution for group-hosted reply spaces (Phase 6 M2)
// ---------------------------------------------------------------------------

export interface OrgRemoteReply {
    postId: string;
    orgId: string;
    promptPostId: string;
    groupDid: string;
    spaceUri: string;
    remoteUri: string;
    remoteCid: string;
    authorUid: string;
    authorDid?: string;
    createdAt: Date;
}

const RemoteReplyRowSchema = z.object({
    post_id: z.string(),
    org_id: z.string(),
    prompt_post_id: z.string(),
    group_did: z.string(),
    space_uri: z.string(),
    remote_uri: z.string(),
    remote_cid: z.string(),
    author_uid: z.string(),
    author_did: z.string().nullable(),
    created_at: sqlDate,
});

function rowToOrgRemoteReply(row: z.infer<typeof RemoteReplyRowSchema>): OrgRemoteReply {
    return {
        postId: row.post_id,
        orgId: row.org_id,
        promptPostId: row.prompt_post_id,
        groupDid: row.group_did,
        spaceUri: row.space_uri,
        remoteUri: row.remote_uri,
        remoteCid: row.remote_cid,
        authorUid: row.author_uid,
        ...(row.author_did ? { authorDid: row.author_did } : {}),
        createdAt: row.created_at,
    };
}

export async function recordOrgRemoteReply(input: {
    postId: string;
    orgId: string;
    promptPostId: string;
    groupDid: string;
    spaceUri: string;
    remoteUri: string;
    remoteCid: string;
    authorUid: string;
    authorDid?: string;
}): Promise<void> {
    await getSql()`
        INSERT INTO org_remote_replies (
            post_id, org_id, prompt_post_id, group_did, space_uri,
            remote_uri, remote_cid, author_uid, author_did
        )
        VALUES (
            ${input.postId},
            ${input.orgId},
            ${input.promptPostId},
            ${input.groupDid},
            ${input.spaceUri},
            ${input.remoteUri},
            ${input.remoteCid},
            ${input.authorUid},
            ${input.authorDid ?? null}
        )
        ON CONFLICT (post_id) DO NOTHING
    `;
}

export async function getOrgRemoteReply(postId: string): Promise<OrgRemoteReply | null> {
    const [row] = parseRows(RemoteReplyRowSchema, await getSql()`
        SELECT post_id, org_id, prompt_post_id, group_did, space_uri,
               remote_uri, remote_cid, author_uid, author_did, created_at
        FROM org_remote_replies
        WHERE post_id = ${postId}
    `);
    return row ? rowToOrgRemoteReply(row) : null;
}

export async function getOrgRemoteRepliesByUris(uris: string[]): Promise<Map<string, OrgRemoteReply>> {
    const result = new Map<string, OrgRemoteReply>();
    const uniqueUris = [...new Set(uris)];
    if (uniqueUris.length === 0) return result;
    const rows = parseRows(RemoteReplyRowSchema, await getSql()`
        SELECT post_id, org_id, prompt_post_id, group_did, space_uri,
               remote_uri, remote_cid, author_uid, author_did, created_at
        FROM org_remote_replies
        WHERE remote_uri = ANY(${uniqueUris}::text[])
    `);
    for (const row of rows) {
        result.set(row.remote_uri, rowToOrgRemoteReply(row));
    }
    return result;
}

export async function listOrgRemoteRepliesByAuthor(authorUid: string): Promise<OrgRemoteReply[]> {
    const rows = parseRows(RemoteReplyRowSchema, await getSql()`
        SELECT post_id, org_id, prompt_post_id, group_did, space_uri,
               remote_uri, remote_cid, author_uid, author_did, created_at
        FROM org_remote_replies
        WHERE author_uid = ${authorUid}
        ORDER BY created_at
    `);
    return rows.map(rowToOrgRemoteReply);
}

/** Every reply on record for an org's group-hosted prompts, oldest first. For org deletion. */
export async function listOrgRemoteReplies(orgId: string): Promise<OrgRemoteReply[]> {
    const rows = parseRows(RemoteReplyRowSchema, await getSql()`
        SELECT post_id, org_id, prompt_post_id, group_did, space_uri,
               remote_uri, remote_cid, author_uid, author_did, created_at
        FROM org_remote_replies
        WHERE org_id = ${orgId}
        ORDER BY created_at
    `);
    return rows.map(rowToOrgRemoteReply);
}

export async function deleteOrgRemoteReply(postId: string): Promise<void> {
    await getSql()`DELETE FROM org_remote_replies WHERE post_id = ${postId}`;
}

// ---------------------------------------------------------------------------
// org_group_write_queue — writes and removals the group host still owes us
// ---------------------------------------------------------------------------

/** `reply`: write it to the group host. `delete_reply`: take it off (migration 0035). */
export type OrgGroupWriteKind = 'reply' | 'delete_reply';

export interface OrgGroupQueuedWrite {
    id: string;
    orgId: string;
    promptPostId: string;
    kind: OrgGroupWriteKind;
    payload: Record<string, unknown>;
    attempts: number;
    lastError: string | null;
    createdAt: Date;
    updatedAt: Date;
}

const QueuedWriteRowSchema = z.object({
    id: z.string(),
    org_id: z.string(),
    prompt_post_id: z.string(),
    kind: z.enum(['reply', 'delete_reply']),
    payload: z.record(z.string(), z.unknown()),
    attempts: sqlNumber,
    last_error: z.string().nullable(),
    created_at: sqlDate,
    updated_at: sqlDate,
});

function rowToQueuedWrite(row: z.infer<typeof QueuedWriteRowSchema>): OrgGroupQueuedWrite {
    return {
        id: row.id,
        orgId: row.org_id,
        promptPostId: row.prompt_post_id,
        kind: row.kind,
        payload: row.payload,
        attempts: row.attempts,
        lastError: row.last_error,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

/**
 * Queue a write. A removal replaces a queued reply with the same id, dropping
 * its content; a reply never replaces anything. The lease is left alone, so a
 * run already writing that reply finds the removal when it finishes.
 */
export async function enqueueOrgGroupWrite(input: {
    id: string;
    orgId: string;
    promptPostId: string;
    kind: OrgGroupWriteKind;
    payload: Record<string, unknown>;
}): Promise<void> {
    await getSql()`
        INSERT INTO org_group_write_queue (id, org_id, prompt_post_id, kind, payload)
        VALUES (${input.id}, ${input.orgId}, ${input.promptPostId}, ${input.kind}, ${JSON.stringify(input.payload)}::jsonb)
        ON CONFLICT (id) DO UPDATE
            SET kind = EXCLUDED.kind,
                payload = EXCLUDED.payload,
                attempts = 0,
                last_error = NULL,
                updated_at = now()
            WHERE EXCLUDED.kind = 'delete_reply'
    `;
}

/**
 * The org's rows no run is holding: least-tried first, then oldest, so rows
 * that keep failing can't fill the page and starve the rest.
 */
export async function listOrgGroupWrites(orgId: string, limit = 50): Promise<OrgGroupQueuedWrite[]> {
    const rows = parseRows(QueuedWriteRowSchema, await getSql()`
        SELECT id, org_id, prompt_post_id, kind, payload, attempts, last_error, created_at, updated_at
        FROM org_group_write_queue
        WHERE org_id = ${orgId} AND (locked_until IS NULL OR locked_until < now())
        ORDER BY attempts ASC, created_at ASC, id ASC
        LIMIT ${limit}
    `);
    return rows.map(rowToQueuedWrite);
}

export async function getOrgGroupWrite(id: string): Promise<OrgGroupQueuedWrite | null> {
    const [row] = parseRows(QueuedWriteRowSchema, await getSql()`
        SELECT id, org_id, prompt_post_id, kind, payload, attempts, last_error, created_at, updated_at
        FROM org_group_write_queue
        WHERE id = ${id}
    `);
    return row ? rowToQueuedWrite(row) : null;
}

/** Replies to one prompt still waiting to be written. For deleting the prompt. */
export async function listQueuedOrgRepliesByPrompt(promptPostId: string): Promise<OrgGroupQueuedWrite[]> {
    const rows = parseRows(QueuedWriteRowSchema, await getSql()`
        SELECT id, org_id, prompt_post_id, kind, payload, attempts, last_error, created_at, updated_at
        FROM org_group_write_queue
        WHERE kind = 'reply' AND prompt_post_id = ${promptPostId}
        ORDER BY created_at
    `);
    return rows.map(rowToQueuedWrite);
}

/** One person's replies still waiting to be written. For account erasure. */
export async function listQueuedOrgRepliesByAuthor(authorUid: string): Promise<OrgGroupQueuedWrite[]> {
    const rows = parseRows(QueuedWriteRowSchema, await getSql()`
        SELECT id, org_id, prompt_post_id, kind, payload, attempts, last_error, created_at, updated_at
        FROM org_group_write_queue
        WHERE kind = 'reply' AND payload ->> 'authorUid' = ${authorUid}
        ORDER BY created_at
    `);
    return rows.map(rowToQueuedWrite);
}

/** Orgs with queued rows and a working group session: what the hourly sweep visits. */
export async function listOrgIdsWithGroupWrites(): Promise<string[]> {
    const rows = parseRows(z.object({ org_id: z.string() }), await getSql()`
        SELECT DISTINCT q.org_id
        FROM org_group_write_queue q
        JOIN organization_groups g ON g.org_id = q.org_id AND g.session_status = 'active'
        ORDER BY q.org_id
    `);
    return rows.map((r) => r.org_id);
}

/**
 * Take a row for ten minutes, longer than one row's work can last (every call
 * in it has a timeout). Null when another run holds it or it is gone.
 */
export async function claimOrgGroupWrite(id: string): Promise<OrgGroupQueuedWrite | null> {
    const [row] = parseRows(QueuedWriteRowSchema, await getSql()`
        UPDATE org_group_write_queue
        SET locked_until = now() + interval '10 minutes'
        WHERE id = ${id} AND (locked_until IS NULL OR locked_until < now())
        RETURNING id, org_id, prompt_post_id, kind, payload, attempts, last_error, created_at, updated_at
    `);
    return row ? rowToQueuedWrite(row) : null;
}

/** Record a failed attempt and let the row go. */
export async function markOrgGroupWriteAttempt(id: string, lastError: string): Promise<void> {
    await getSql()`
        UPDATE org_group_write_queue
        SET attempts = attempts + 1,
            last_error = ${lastError},
            locked_until = NULL,
            updated_at = now()
        WHERE id = ${id}
    `;
}

/**
 * Drop a finished row, if it is still the kind that was finished. False means
 * a removal replaced the reply while it was being written.
 */
export async function finishOrgGroupWrite(id: string, kind: OrgGroupWriteKind): Promise<boolean> {
    const rows = parseRows(z.object({ id: z.string() }), await getSql()`
        DELETE FROM org_group_write_queue WHERE id = ${id} AND kind = ${kind} RETURNING id
    `);
    return rows.length > 0;
}

export async function countOrgGroupWrites(orgId: string): Promise<number> {
    const [row] = parseRows(z.object({ count: sqlNumber }), await getSql()`
        SELECT COUNT(*)::int AS count
        FROM org_group_write_queue
        WHERE org_id = ${orgId}
    `);
    return row?.count ?? 0;
}

/** What is waiting, by kind: replies to publish, and deleted replies to remove. */
export async function countOrgGroupWritesByKind(orgId: string): Promise<{ replies: number; removals: number }> {
    const [row] = parseRows(z.object({ replies: sqlNumber, removals: sqlNumber }), await getSql()`
        SELECT COUNT(*) FILTER (WHERE kind = 'reply')::int AS replies,
               COUNT(*) FILTER (WHERE kind = 'delete_reply')::int AS removals
        FROM org_group_write_queue
        WHERE org_id = ${orgId}
    `);
    return row ?? { replies: 0, removals: 0 };
}
