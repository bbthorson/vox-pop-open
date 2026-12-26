import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';

/**
 * Private prompts in Postgres (migration 0036, `docs/decisions/private-prompts.md`).
 *
 * Storage only. Who may see a row is `lib/private-prompt-access.ts`, which every
 * route goes through; the lookups here answer whoever asks.
 */

const RowSchema = z.object({
    post_id: z.string(),
    space_skey: z.string(),
    link_token: z.string(),
    author_uid: z.string(),
    recipient_did: z.string(),
    recipient_handle: z.string().nullable(),
    transcribe: z.boolean(),
    created_at: sqlDate,
    expires_at: sqlDate,
    opened_at: sqlDate.nullable(),
    played_at: sqlDate.nullable(),
    reply_post_id: z.string().nullable(),
    replied_at: sqlDate.nullable(),
});

export interface PrivatePrompt {
    postId: string;
    spaceSkey: string;
    linkToken: string;
    authorUid: string;
    recipientDid: string;
    recipientHandle: string | null;
    transcribe: boolean;
    createdAt: Date;
    expiresAt: Date;
    openedAt: Date | null;
    playedAt: Date | null;
    replyPostId: string | null;
    repliedAt: Date | null;
}

function toPrivatePrompt(row: z.infer<typeof RowSchema>): PrivatePrompt {
    return {
        postId: row.post_id,
        spaceSkey: row.space_skey,
        linkToken: row.link_token,
        authorUid: row.author_uid,
        recipientDid: row.recipient_did,
        recipientHandle: row.recipient_handle,
        transcribe: row.transcribe,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        openedAt: row.opened_at,
        playedAt: row.played_at,
        replyPostId: row.reply_post_id,
        repliedAt: row.replied_at,
    };
}

const toPrivatePrompts = (rows: unknown): PrivatePrompt[] => parseRows(RowSchema, rows).map(toPrivatePrompt);

export type NewPrivatePrompt = Pick<
    PrivatePrompt,
    | 'postId'
    | 'spaceSkey'
    | 'linkToken'
    | 'authorUid'
    | 'recipientDid'
    | 'recipientHandle'
    | 'transcribe'
    | 'createdAt'
    | 'expiresAt'
>;

/**
 * `createdAt` comes from the caller, not `now()`: the list cursor carries it as
 * a JavaScript date, and the database's microseconds would not survive that.
 */
export async function insertPrivatePrompt(prompt: NewPrivatePrompt): Promise<void> {
    await getSql()`
        INSERT INTO private_prompts (
            post_id, space_skey, link_token, author_uid, recipient_did, recipient_handle,
            transcribe, created_at, expires_at
        ) VALUES (
            ${prompt.postId}, ${prompt.spaceSkey}, ${prompt.linkToken}, ${prompt.authorUid},
            ${prompt.recipientDid}, ${prompt.recipientHandle}, ${prompt.transcribe},
            ${prompt.createdAt.toISOString()}, ${prompt.expiresAt.toISOString()}
        )
    `;
}

export async function getPrivatePrompt(postId: string): Promise<PrivatePrompt | null> {
    const rows = await getSql()`SELECT * FROM private_prompts WHERE post_id = ${postId}`;
    return toPrivatePrompts(rows)[0] ?? null;
}

export async function getPrivatePromptByToken(linkToken: string): Promise<PrivatePrompt | null> {
    const rows = await getSql()`SELECT * FROM private_prompts WHERE link_token = ${linkToken}`;
    return toPrivatePrompts(rows)[0] ?? null;
}

/** Where a page of the author's list starts: just after this row. */
export interface PrivatePromptCursor {
    createdAt: Date;
    postId: string;
}

/** The author's prompts, newest first. */
export async function listPrivatePromptsByAuthor(
    authorUid: string,
    limit: number,
    after?: PrivatePromptCursor,
): Promise<PrivatePrompt[]> {
    const sql = getSql();
    const rows = after
        ? await sql`
              SELECT * FROM private_prompts
              WHERE author_uid = ${authorUid}
                AND (created_at, post_id) < (${after.createdAt.toISOString()}::timestamptz, ${after.postId})
              ORDER BY created_at DESC, post_id DESC
              LIMIT ${limit}
          `
        : await sql`
              SELECT * FROM private_prompts
              WHERE author_uid = ${authorUid}
              ORDER BY created_at DESC, post_id DESC
              LIMIT ${limit}
          `;
    return toPrivatePrompts(rows);
}

/** Every prompt a person sent or was sent. For account erasure. */
export async function listPrivatePromptsInvolving(uid: string, did: string | null): Promise<PrivatePrompt[]> {
    const rows = await getSql()`
        SELECT * FROM private_prompts
        WHERE author_uid = ${uid} OR recipient_did = ${did}
        ORDER BY created_at
    `;
    return toPrivatePrompts(rows);
}

/** Prompts nobody opened in time, longest overdue first. */
export async function listExpiredPrivatePrompts(limit: number): Promise<PrivatePrompt[]> {
    const rows = await getSql()`
        SELECT * FROM private_prompts
        WHERE opened_at IS NULL AND expires_at <= now()
        ORDER BY expires_at
        LIMIT ${limit}
    `;
    return toPrivatePrompts(rows);
}

/**
 * Record that the recipient opened the prompt. The first time counts. False when
 * the prompt is gone or ran out before they got here, so an open and the sweep
 * can't both win.
 */
export async function markPrivatePromptOpened(postId: string): Promise<boolean> {
    const rows = await getSql()`
        UPDATE private_prompts SET opened_at = COALESCE(opened_at, now())
        WHERE post_id = ${postId} AND (opened_at IS NOT NULL OR expires_at > now())
        RETURNING post_id
    `;
    return rows.length > 0;
}

/**
 * Record that the recipient pressed play. The first time counts. Playing counts
 * as opening too: the sweep deletes prompts that were never opened.
 */
export async function markPrivatePromptPlayed(postId: string): Promise<void> {
    await getSql()`
        UPDATE private_prompts
        SET played_at = COALESCE(played_at, now()), opened_at = COALESCE(opened_at, now())
        WHERE post_id = ${postId}
    `;
}

/**
 * Attach the one reply. False when there already is one or the prompt was taken
 * back meanwhile; the caller then deletes the reply it just made. Answering
 * counts as opening, so the sweep never takes a prompt that has a reply.
 */
export async function attachPrivatePromptReply(postId: string, replyPostId: string): Promise<boolean> {
    const rows = await getSql()`
        UPDATE private_prompts SET reply_post_id = ${replyPostId}, replied_at = now(), opened_at = COALESCE(opened_at, now())
        WHERE post_id = ${postId} AND reply_post_id IS NULL
        RETURNING post_id
    `;
    return rows.length > 0;
}

/** The reply was deleted, so the recipient can record another. */
export async function detachPrivatePromptReply(replyPostId: string): Promise<void> {
    await getSql()`
        UPDATE private_prompts SET reply_post_id = NULL, replied_at = NULL WHERE reply_post_id = ${replyPostId}
    `;
}

export async function deletePrivatePromptRow(postId: string): Promise<void> {
    await getSql()`DELETE FROM private_prompts WHERE post_id = ${postId}`;
}

export async function blockPrivatePromptSender(recipientDid: string, senderUid: string): Promise<void> {
    await getSql()`
        INSERT INTO private_prompt_blocks (recipient_did, sender_uid)
        VALUES (${recipientDid}, ${senderUid})
        ON CONFLICT DO NOTHING
    `;
}

export async function isPrivatePromptSenderBlocked(recipientDid: string, senderUid: string): Promise<boolean> {
    const rows = await getSql()`
        SELECT 1 AS blocked FROM private_prompt_blocks
        WHERE recipient_did = ${recipientDid} AND sender_uid = ${senderUid}
    `;
    return rows.length > 0;
}
