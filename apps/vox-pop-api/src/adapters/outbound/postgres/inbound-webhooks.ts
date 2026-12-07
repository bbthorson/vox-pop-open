import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { INBOUND_WEBHOOK_TOKEN_PREFIX } from '@vox-pop/shared';
import { getSql } from '../../../lib/neon.js';
import { sqlNumber } from '../../../lib/sql-rows.js';

/**
 * Per-user inbound audio webhooks — Postgres `inbound_webhooks`
 * (see `migrations/0021_inbound_webhooks.sql`).
 *
 * Each webhook gives a creator a dedicated `POST /api/v1/ingest/{id}` URL and
 * a long-lived bearer token (`vpwh_…`) stored only as a sha256 digest, matching
 * `api-keys.ts`. The plaintext token is returned exactly once at creation.
 */

export const MAX_ACTIVE_INBOUND_WEBHOOKS = 10;

const InboundWebhookRowSchema = z.object({
    id: z.string(),
    uid: z.string(),
    name: z.string(),
    prompt_id: z.string().nullable(),
    token_hint: z.string(),
    created_at: z.coerce.date(),
    last_used_at: z.coerce.date().nullable(),
    revoked_at: z.coerce.date().nullable(),
});

export interface InboundWebhookSummary {
    id: string;
    name: string;
    /** Target prompt ID, or null to follow the owner's voicemail default / latest prompt. */
    promptId: string | null;
    /** Last four characters of the bearer token. */
    hint: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    revokedAt: Date | null;
}

function toSummary(row: z.infer<typeof InboundWebhookRowSchema>): InboundWebhookSummary {
    return {
        id: row.id,
        name: row.name,
        promptId: row.prompt_id,
        hint: row.token_hint,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
    };
}

export function isInboundWebhookToken(token: string): boolean {
    return (
        token.startsWith(INBOUND_WEBHOOK_TOKEN_PREFIX) &&
        token.length > INBOUND_WEBHOOK_TOKEN_PREFIX.length
    );
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

export type CreateInboundWebhookResult =
    | { ok: true; token: string; summary: InboundWebhookSummary }
    | { ok: false; reason: 'limit_reached' };

export async function createInboundWebhook(
    uid: string,
    input: { name: string; promptId?: string | null },
): Promise<CreateInboundWebhookResult> {
    const active: unknown[] = await getSql()`
        SELECT count(*)::int AS n FROM inbound_webhooks WHERE uid = ${uid} AND revoked_at IS NULL
    `;
    const { n } = z.object({ n: sqlNumber }).parse(active[0]);
    if (n >= MAX_ACTIVE_INBOUND_WEBHOOKS) return { ok: false, reason: 'limit_reached' };

    const token = `${INBOUND_WEBHOOK_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const id = randomBytes(12).toString('hex');
    const promptId = input.promptId ?? null;
    const rows: unknown[] = await getSql()`
        INSERT INTO inbound_webhooks (id, uid, name, prompt_id, token_hash, token_hint)
        VALUES (${id}, ${uid}, ${input.name}, ${promptId}, ${hashToken(token)}, ${token.slice(-4)})
        RETURNING id, uid, name, prompt_id, token_hint, created_at, last_used_at, revoked_at
    `;
    return { ok: true, token, summary: toSummary(InboundWebhookRowSchema.parse(rows[0])) };
}

export async function listInboundWebhooks(uid: string): Promise<InboundWebhookSummary[]> {
    const rows: unknown[] = await getSql()`
        SELECT id, uid, name, prompt_id, token_hint, created_at, last_used_at, revoked_at
        FROM inbound_webhooks
        WHERE uid = ${uid}
        ORDER BY created_at DESC, id
    `;
    return rows.map((r) => toSummary(InboundWebhookRowSchema.parse(r)));
}

export async function updateInboundWebhook(
    uid: string,
    id: string,
    patch: { name?: string; promptId?: string | null },
): Promise<InboundWebhookSummary | null> {
    const hasName = patch.name !== undefined;
    const hasPromptId = patch.promptId !== undefined;
    if (!hasName && !hasPromptId) return null;

    const rows: unknown[] = await getSql()`
        UPDATE inbound_webhooks
        SET
            name = CASE WHEN ${hasName} THEN ${patch.name ?? ''} ELSE name END,
            prompt_id = CASE WHEN ${hasPromptId} THEN ${patch.promptId ?? null} ELSE prompt_id END
        WHERE id = ${id} AND uid = ${uid} AND revoked_at IS NULL
        RETURNING id, uid, name, prompt_id, token_hint, created_at, last_used_at, revoked_at
    `;
    if (rows.length === 0) return null;
    return toSummary(InboundWebhookRowSchema.parse(rows[0]));
}

export async function revokeInboundWebhook(uid: string, id: string): Promise<boolean> {
    const rows: unknown[] = await getSql()`
        UPDATE inbound_webhooks SET revoked_at = now()
        WHERE id = ${id} AND uid = ${uid} AND revoked_at IS NULL
        RETURNING id
    `;
    return rows.length > 0;
}

export interface VerifiedInboundWebhook {
    id: string;
    uid: string;
    promptId: string | null;
}

/**
 * Verify a `(webhookId, token)` pair on an inbound `POST /api/v1/ingest/:id`.
 * Records `last_used_at` on success; returns `null` for missing, wrong, or revoked tokens.
 */
export async function verifyInboundWebhook(
    id: string,
    token: string,
): Promise<VerifiedInboundWebhook | null> {
    if (!id || !isInboundWebhookToken(token)) return null;
    const rows: unknown[] = await getSql()`
        UPDATE inbound_webhooks SET last_used_at = now()
        WHERE id = ${id} AND token_hash = ${hashToken(token)} AND revoked_at IS NULL
        RETURNING id, uid, prompt_id
    `;
    if (rows.length === 0) return null;
    const row = z
        .object({ id: z.string(), uid: z.string(), prompt_id: z.string().nullable() })
        .parse(rows[0]);
    return { id: row.id, uid: row.uid, promptId: row.prompt_id };
}
