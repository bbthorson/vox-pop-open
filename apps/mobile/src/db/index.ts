/**
 * Local DB barrel — the handle, migrations, and typed row shapes.
 *
 * Row shapes mirror the DDL in schema.ts. They are mobile-private (the SQLite
 * schema is not an API contract, so it stays out of `@vox-pop/shared` per the
 * schema-placement rule, spec § 9). Where a field maps to a shared enum, we
 * reuse the union from the record types rather than restating string literals.
 */

export { getDb } from './client';

export type LifecycleStatus = 'active' | 'dormant' | 'archived';
/**
 * `inbox_cache.status`. Narrower than the API's `ReplyFeedStatus` on purpose —
 * `all` is a *query* over these two values, never a stored one.
 *
 * Also the union `PATCH /replies/{postId}/status` accepts. There is deliberately
 * no `deleted`: destroying the audio would mean deleting the Antiphony post,
 * which is a platform concern, so archive is the terminal action.
 */
export type ReplyInboxStatus = 'live' | 'archived';

/**
 * The AI score enums. Type-only and taken from the wire mirror, which is
 * contract-tested against the BFF's openapi.json, so the cache columns cannot
 * name a value the server never sends. `import type` is erased, so this adds no
 * runtime edge between the DB barrel and the services.
 */
export type { ReplyEnergyLevel, ReplySentiment } from '@/services/reply-wire';
import type { ReplyEnergyLevel, ReplySentiment } from '@/services/reply-wire';
export type ScreeningAction = 'allow' | 'screen';
export type ScreeningSource = 'manual' | 'contact-sync' | 'callback';

/** `contacts` — device source of truth for raw contact fields. */
export interface ContactRow {
    id: string;
    name: string;
    phone_e164: string | null;
    phone_hash: string | null;
    avatar_uri: string | null;
    lifecycle_status: LifecycleStatus;
    last_interaction_ts: number | null;
    cadence_days: number | null;
    relationship_score: number | null;
    target_uid: string | null;
    /**
     * The viewer's private note about this person, held here ONLY while
     * `target_uid` is null — see the v4 migration. Once a Vox Pop account is
     * resolved the note becomes CRM enrichment and lives in
     * `crm_enrichment_mirror`, and this column goes back to null.
     */
    notes: string | null;
    /**
     * JSON array of the viewer's tags for this person. Same two-homes rule as
     * {@link ContactRow.notes} — populated only while `target_uid` is null.
     */
    tags: string | null;
    updated_at: number;
}

/**
 * `crm_enrichment_mirror` — mirror of `PersonEnrichmentRecord` (canonical: the
 * BFF's `/people/{uid}/notes`).
 *
 * `notes`, `tags` and `display_name` are the locally-editable third; the rest is
 * server-owned and arrives on a pull. Nothing here is raw PII: a person's *name*
 * as the device knows it lives on `contacts`, which is device-canonical
 * (spec § 3, § 7) — `display_name` is the viewer's own CRM label, which the
 * creator also sees on the web dashboard.
 */
export interface CrmEnrichmentRow {
    target_uid: string;
    notes: string | null;
    tags: string | null; // JSON array
    /** The viewer's own label for this person. '' and NULL both mean "unset". */
    display_name: string | null;
    lifecycle_status: LifecycleStatus | null;
    relationship_score: number | null;
    cadence_days: number | null;
    last_interaction_ts: number | null;
    updated_at: number;
}

/** `screening_cache` — cache of ScreeningRuleRecord (canonical: BFF). */
export interface ScreeningRow {
    id: string;
    owner_id: string;
    e164: string;
    label: string | null;
    action: ScreeningAction;
    source: ScreeningSource;
    expires_at: number | null;
    created_at: number;
    updated_at: number;
}

/** `inbox_cache` — cache of voicemail/reply views + AI fields. */
export interface InboxRow {
    id: string;
    prompt_id: string | null;
    caller_uid: string | null;
    caller_label: string | null;
    audio_url: string | null;
    duration_ms: number | null;
    transcript: string | null;
    summary: string | null;
    /** AI scores (owner-tier, server-owned). NULL until the reply is scored. */
    sentiment: ReplySentiment | null;
    energy_level: ReplyEnergyLevel | null;
    /** 1–10. Compare against null, never truthiness. */
    engagement_score: number | null;
    is_unread: number; // 0/1
    /**
     * App-layer inbox lifecycle. Written by both sides now that the device has
     * an archive affordance, which is what `local_dirty` arbitrates.
     */
    status: ReplyInboxStatus;
    /** The owner's private notes on this voicemail. */
    notes: string | null;
    /**
     * JSON array of the locally-owned column names carrying an unconfirmed local
     * write — see `services/inbox-cache.ts`. Never read raw; `parseLocalDirty`
     * narrows it.
     */
    local_dirty: string | null;
    created_at: number;
    updated_at: number;
}

/**
 * What a queued write does to its target.
 *
 * Declared here rather than in `sync/ports.ts` because {@link OutboxRow} needs
 * it and the row shapes are this module's job; `ports.ts` re-exports it so the
 * sync layer has one name for it. It used to be stated in both places, which
 * lasted exactly until a third op was added.
 */
export type OutboxOp = 'upsert' | 'delete' | 'merge';

/** `outbox` — pending offline write. */
export interface OutboxRow {
    id: number;
    entity: string;
    op: OutboxOp;
    entity_id: string;
    payload: string; // JSON
    created_at: number;
    attempts: number;
    last_error: string | null;
}
