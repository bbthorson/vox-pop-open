import { z } from 'zod';
import { BlobRefSchema } from './blob';

// #region URL Helpers
// =================================================================================================

/**
 * Reusable http/https scheme allowlist refinement.
 *
 * `z.string().url()` accepts any scheme including `javascript:`, `data:`, and
 * `vbscript:`, which are stored-XSS vectors when values land in an `<a href>`.
 * Wrap any user-supplied URL field with this helper instead of bare `.url()`.
 *
 * Usage:
 *   website: httpsUrl().nullable().optional()
 *   url:     httpsUrl()
 *
 * Audit ref: M7 — javascript: URLs in profile links.
 */
export function httpsUrl() {
    return z
        .string()
        .trim() // normalize accidental copy/paste whitespace before validating
        .url()
        .refine((u) => /^https?:\/\//i.test(u), {
            message: 'URL must use the http or https scheme',
        });
}

// #endregion

// #region Core Schemas
// =================================================================================================

/**
 * Timestamp schema (strict).
 *
 * Accepts every shape a timestamp reaches us as across our transports — an
 * object with `toDate()` or `{seconds, nanoseconds}` (what the Firestore admin
 * SDK hands back), an ISO string (what JSON gives us over HTTP), an epoch
 * number, or a native Date — and produces a `Date`. **The Date is validated**
 * — if the input
 * coerces to an Invalid Date (e.g. `new Date("")` or a malformed string),
 * the parse fails loudly via a `ZodIssue` rather than returning a
 * downstream-crashing value.
 *
 * Why strict: PR #425 added defensive coercion in ReplyListItem after the
 * dashboard was crashing on `formatDistanceToNow(invalid)` calls. The
 * underlying issue was that `z.string()` here accepted any string and
 * `new Date(badString)` produces Invalid Date, which Zod returned
 * successfully. Rejecting at the schema boundary keeps downstream
 * `formatDistanceToNow` / `.toISOString()` callers safe by construction.
 *
 * Why not `FirestoreTimestampSchema` (its name until now): the behaviour is
 * store-neutral — it coerces a timestamp from whatever the wire or the store
 * hands over — but the old name dragged the vendor into layers that have no
 * Firestore dependency and never will (`apps/mobile`'s wire parsers,
 * `packages/bff-client`, the dashboard components). Firestore access is confined
 * to `apps/vox-pop-api/src/adapters/outbound/firebase/`; the shared type
 * vocabulary should not be the thing that leaks it back out.
 */
export const TimestampSchema = z.union([
    z.object({
        seconds: z.number(),
        nanoseconds: z.number(),
    }),
    z.object({
        toDate: z.unknown(),
    }),
    z.string(),
    z.number(),
    z.date(),
]).transform((data: unknown, ctx) => {
    let date: Date;
    if (data instanceof Date) {
        date = data;
    } else if (typeof data === 'string') {
        date = new Date(data);
    } else if (typeof data === 'number') {
        date = new Date(data);
    } else if (typeof (data as { toDate?: () => Date }).toDate === 'function') {
        date = (data as { toDate: () => Date }).toDate();
    } else {
        const timestamp = data as { seconds: number; nanoseconds: number };
        date = new Date(timestamp.seconds * 1000 + timestamp.nanoseconds / 1000000);
    }
    if (Number.isNaN(date.getTime())) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Timestamp coerced to Invalid Date',
        });
        return z.NEVER;
    }
    return date;
});
export type Timestamp = Date;

// #endregion

// #region Records (Database Schemas)
// =================================================================================================

/**
 * The raw user data stored in Firestore.
 */
export const UserRecordSchema = z.object({
    /** Unique Firebase UID */
    id: z.string(),
    /** Public handle (e.g. @brad). Optional for Lite Users. */
    handle: z.string().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/).nullable().optional(),

    /** User stated intent (e.g. "Podcaster", "Listener") */
    usageIntent: z.string().nullable().optional(),
    /**
     * Domain for federated handle support.
     *
     * Nothing reads this yet — federated handles are not implemented — so the
     * change from the old `voxpop.com` default is inert for behavior. Corrected
     * anyway: that is a domain we do not own, and an unused default is exactly
     * the kind of thing that gets picked up as truth once the feature lands.
     */
    domain: z.string().default('voxpop.audio'),
    /**
     * Display Name (e.g. "Brad Thorson"). Nullable: Firestore stores `null`
     * when the user clears this field via the settings form, and the schema
     * must match storage reality or `UserRecordSchema.parse` (in
     * `getUserRecordByUid`) will throw.
     */
    displayName: z.string().max(50).nullable().optional(),
    /** Short bio/description — nullable for the same reason as displayName. */
    bio: z.string().max(160).nullable().optional(),
    /** URL to avatar image — nullable for the same reason as displayName. */
    avatarUrl: httpsUrl().nullable().optional(),
    /** Optional personal website surfaced on the public profile. */
    website: httpsUrl().nullable().optional(),
    /** Up to 5 additional public links (label + URL) shown under the bio. */
    links: z.array(z.object({
        label: z.string().min(1).max(40),
        url: httpsUrl(),
    })).max(5).optional(),
    /** When true and a Bluesky identity is linked, surfaces it on the public profile. */
    showBlueskyPublicly: z.boolean().optional(),
    /** Server timestamp of creation */
    createdAt: TimestampSchema,
    /**
     * Individual account tier — free or creator_pro. **The** field every paid
     * gate reads (see `docs/feature-gates.md`); `tierSource` below records how
     * it got its value.
     *
     * Do not confuse with `CallForwardingConfigSchema.tier` (`free | paid`,
     * meaning shared vs. dedicated *number*) or `OrganizationRecordSchema.tier`
     * (the org's plan). Three unrelated fields, one name — conflating the first
     * two produced a PR that claimed telephony was gated when it wasn't.
     */
    tier: z.enum(['free', 'creator_pro']).default('free'),
    /**
     * How the current `tier` was assigned. Without this there is no way to
     * answer "why is this account on creator_pro" — which makes reconciling
     * against billing guesswork, and makes a mistaken grant indistinguishable
     * from a paid subscription.
     *
     * Absent on legacy docs, which read as `'default'`.
     *
     * Deliberately **no `expiresAt`**: an expiry is only correct if every read
     * site applies it, and the first one that forgets yields a silently stale
     * entitlement that grants paid access indefinitely. Downgrades flip `tier`
     * directly instead — from the Stripe webhook, or by hand.
     */
    tierSource: z.enum(['default', 'manual_grant', 'stripe']).optional(),
    /** When `tier` was last changed from its default. */
    tierGrantedAt: TimestampSchema.optional(),
    /** Admin uid behind a `manual_grant`. Feeds the `/admin` audit view. */
    tierGrantedBy: z.string().optional(),
    /**
     * Account status. Deactivated accounts retain data but are excluded from
     * lookups. `disabled` is the operator console's reversible block: the
     * account keeps its profile and content but cannot be issued a session.
     */
    status: z.enum(['active', 'deactivated', 'disabled']).default('active'),
    /** Timestamp when the account was deactivated (soft deleted) */
    deactivatedAt: TimestampSchema.optional(),
    // `orgMemberships` — a denormalized `{ orgId: role }` map — was removed in
    // Wave 4 of the Cloudflare migration (2026-08-17). It existed because
    // Firestore cannot join, so "every organization this user belongs to" had to
    // be copied onto the user document and kept in step by a trigger (later
    // `org-membership-sync.ts`, now deleted). Postgres answers it with
    // `WHERE uid = $1` against `organization_members`, which is the source of
    // truth the map was always a stale copy of. Nothing ever read the map;
    // exactly one production document carried one.
});
export type UserRecord = z.infer<typeof UserRecordSchema>;

/**
 * The raw prompt data stored in Firestore.
 */
export const PromptRecordSchema = z.object({
    /** Unique Prompt ID */
    id: z.string(),
    /** ID of the User who created this prompt. Always a user ID, never an org ID. @see UserRecord */
    authorId: z.string(),
    /** Organization context this prompt belongs to (null = personal/no org) */
    orgId: z.string().nullable().optional(),
    /** The main text of the question/prompt */
    title: z.string().min(3),
    /** Optional extra context */
    description: z.string().nullable().optional(),
    /** User who created this prompt (differs from authorId when org-owned) */
    createdBy: z.string().optional(),
    /** URL to the recorded audio file (GCS) */
    audioUrl: httpsUrl().or(z.literal('')),
    /** AT Protocol blob reference (future replacement for audioUrl) */
    audio: BlobRefSchema.optional(),
    /**
     * AT Protocol URI returned by the publisher after a successful
     * `repo.putRecord` against the author's PDS — e.g.
     * `at://did:plc:abc123/com.voxpop.audio.prompt/3kj4...`. Optional,
     * no migration: existing rows leave it unset. Format-validated so
     * malformed strings surface at the schema-parse boundary rather than
     * being silently stored.
     */
    atprotoUri: z.string().regex(/^at:\/\/.+/).optional(),
    /** Server timestamp of creation */
    createdAt: TimestampSchema,
    /**
     * Life-cycle status.
     * - `live`: Visible and accepting replies.
     * - `archived`: Visible but closed for new replies.
     * - `deleted`: Soft deleted.
     */
    status: z.enum(['live', 'archived', 'deleted']).default('live'),
    /** AI Enrichment Fields */
    aiStatus: z.enum(['pending', 'complete', 'error']).optional(),
    aiError: z.string().optional(),
    aiSummary: z.string().optional(),
    aiLabels: z.array(z.string().max(64)).max(50).optional(),
    transcription: z.string().optional(),
    /**
     * Pre-computed waveform peaks (normalized 0–1) for instant audio visualization.
     *
     * Deliberately unbounded: this is a **read** schema for existing Firestore
     * documents, so a value/length assertion here can only turn stored data
     * into a hard parse failure — it gates no writes. The peak-range
     * convention isn't settled either (`apps/embed` documents peaks as 0–100
     * ints on the wire and divides by 100 in `normalizeWaveform`), so a 0–1
     * bound risks rejecting valid rows. Bound this at the write path, and only
     * after auditing what's actually stored.
     */
    waveformPeaks: z.array(z.number()).optional(),
});
export type PromptRecord = z.infer<typeof PromptRecordSchema>;

/**
 * The raw reply data stored in Firestore.
 *
 * AI-derived fields (transcription, sentiment, engagement score, voice
 * isolation, social-share video, etc.) live on `ReplyEnrichmentRecord`
 * at `enrichments/replies/items/{id}` — see § 1 of
 * `specs/ai-enrichment-split.md`. Only ingestion-time outputs that a
 * self-hoster without paid AI still needs (waveform peaks + audio
 * duration) remain on the canonical doc.
 */
export const ReplyRecordSchema = z.object({
    /** Unique Reply ID */
    id: z.string(),
    /** The Prompt being replied to. @see PromptRecord */
    promptId: z.string(),
    /** The User who replied. @see UserRecord */
    authorId: z.string(),
    /** URL to the recorded audio file (GCS) */
    audioUrl: httpsUrl(),
    /** AT Protocol blob reference (future replacement for audioUrl) */
    audio: BlobRefSchema.optional(),
    /** Server timestamp of creation */
    createdAt: TimestampSchema,
    /**
     * Life-cycle status.
     * - `live`: Visible and accepting replies.
     * - `archived`: Visible but closed for new replies.
     * - `deleted`: Soft deleted.
     */
    status: z.enum(['live', 'archived', 'deleted']).default('live'),
    /**
     * Pre-computed waveform peaks (normalized 0–1) for instant audio
     * visualization. **Stays on canonical** (does NOT move to the
     * enrichment doc) — produced by a plain ffmpeg pass at ingestion,
     * not an AI step; a self-hoster without paid-tier AI still needs
     * this on every reply for the audio player. See
     * `specs/ai-enrichment-split.md` § 5.
     */
    waveformPeaks: z.array(z.number()).optional(),
    /**
     * Duration of the audio in seconds, computed server-side from
     * ffmpeg. **Stays on canonical** (same reasoning as `waveformPeaks`
     * above — ingestion ffmpeg output, not an AI enrichment). See
     * `specs/ai-enrichment-split.md` § 5.
     */
    audioDurationSec: z.number().optional(),
});
export type ReplyRecord = z.infer<typeof ReplyRecordSchema>;

/**
 * Reply Enrichment Record. Per-reply CRM data owned by the prompt-author
 * (the "viewer" with read/write access). Stored at
 * `enrichments/replies/{replyId}` — a separate namespace from the canonical
 * `replies/{replyId}` so a self-hoster running only the canonical platform
 * sees clean records without phantom CRM fields. See specs/data-separation.md § 3.
 *
 * `id` matches the parent reply's id by convention (same doc id, sibling
 * collection space).
 */
export const ReplyEnrichmentRecordSchema = z.object({
    id: z.string(),
    /** Private notes by the prompt author about this reply. */
    notes: z.string().optional(),

    // === AI-enrichment fields (sole source of truth post Stage 4) ===
    //
    // These lifted off canonical in Stage 4 of `specs/ai-enrichment-split.md`.
    // `functions/` no longer writes them at all: its only writer was the
    // social-video callable, deleted 2026-08-14 along with the
    // `replyEnrichmentRef` helper it addressed this doc through (and, on
    // 2026-08-06, the `replyEnrichmentDualWrite.ts` field-router before that).
    // The live writer is the BFF —
    // `apps/vox-pop-api/src/adapters/outbound/firebase/reply-app-enrichment-firebase.ts`.

    // --- AI core (Gemini-generated) ---
    aiStatus: z.enum(['pending', 'complete', 'error', 'skipped_too_short', 'gated']).optional(),
    aiError: z.string().optional(),
    aiSummary: z.string().optional(),
    aiLabels: z.array(z.string()).optional(),
    transcription: z.string().optional(),
    sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional(),
    /** Must match the widened enum in `ReplyRecordSchema.energyLevel`. */
    energyLevel: z.enum(['High', 'Low', 'Neutral']).optional(),
    engagementScore: z.number().min(1).max(10).optional(),

    // --- Voice isolation (ElevenLabs, paid tier) ---
    /** Noise-reduced audio URL — replaces `audioUrl` for downstream players when present. PUBLIC. */
    enhancedAudioUrl: httpsUrl().optional(),
    /** Storage path companion to `enhancedAudioUrl` — private. */
    enhancedStoragePath: z.string().optional(),
});
export type ReplyEnrichmentRecord = z.infer<typeof ReplyEnrichmentRecordSchema>;

/**
 * Stream 4 F4 ("app-enrichment home") — the successor to
 * `ReplyEnrichmentRecordSchema` above for Antiphony-backed replies. Same
 * tier-2 namespace (`enrichments/replies/items/{id}`), but `id` is now an
 * Antiphony **post id** (the `at://` uri's last path segment — see
 * `postIdFromUri` in `apps/vox-pop-api/src/lib/reply-creation.ts`), not the
 * legacy `replyId`.
 *
 * ⚠️ **The reason these two coexisted no longer holds.** This comment used to
 * say the legacy schema "keeps serving the still-live core-api pipeline
 * (`functions/src/triggers/replies.ts::transcribeAndScore`)". Both are gone —
 * core-api in Stream 4 E2, `functions/` on 2026-08-15 — and as of 2026-08-22
 * `ReplyEnrichmentRecordSchema` has no importer anywhere in the workspace
 * outside its own definition. It is a deletion candidate, left in place here
 * because removing an exported schema from a shared package is a decision to
 * take deliberately rather than as a side effect of a docs pass.
 *
 * **Deliberately narrower than the legacy record — reshaped, not folded
 * verbatim.** Carries only the core AI cluster (the actual Gemini output)
 * plus `notes`. Two legacy clusters are dropped, not deferred-as-optional:
 * - **Voice isolation** (`enhancedAudioUrl`/`enhancedStoragePath`) depends on
 *   writing derived audio artifacts to blob storage — which bucket, and who
 *   signs the URL, is the still-open "audio storage + signing ownership"
 *   decision in the forward plan. Including these fields now would bake in a
 *   guess about where that storage lives before that decision is made.
 *   (**Social-share video** used to be named here too. That feature is gone —
 *   deleted 2026-08-14, catalogued as `enrichment.social-video`
 *   `status: removed` — and its field cluster came off the legacy schema above
 *   on 2026-08-31, so there is nothing left for this schema to decline to
 *   carry.)
 * - **Waveform peaks / audio duration** were never on the legacy enrichment
 *   record to begin with (they stayed on canonical `ReplyRecord` — ffmpeg
 *   output, not AI-derived). Under Antiphony they're already carried by
 *   `AudioEmbedView.waveform`/`durationMs` (`types/audio.ts`), so there's
 *   nothing to replicate here.
 *
 * The Firebase binding lives at
 * `apps/vox-pop-api/src/adapters/outbound/firebase/reply-app-enrichment-firebase.ts`
 * (batched read/merge against `enrichments/replies/items/{postId}`), wired to
 * `ReplyAppEnrichmentService`; the composed reads merge it via
 * `composeReplyViews`, and the app-action writers (notes/status/read) populate
 * it. The AI **producer** (sentiment/engagement + transcription fallback) is
 * still deferred — its long-term shape is a Cloud Tasks → BFF handler; until it
 * lands `aiStatus` is simply absent (FE shows its "processing" placeholder).
 */
export const ReplyAppEnrichmentRecordSchema = z.object({
    /** The reply's Antiphony post id (not the legacy `replyId`). */
    id: z.string(),
    /** Private notes by the prompt author about this reply. Same semantics
     *  as the legacy record's `notes` — single-value, author-only (a reply
     *  has exactly one recipient, unlike the per-viewer `PersonEnrichmentRecord`). */
    notes: z.string().optional(),
    aiStatus: z.enum(['pending', 'complete', 'error', 'skipped_too_short', 'gated']).optional(),
    aiError: z.string().optional(),
    /** When the enrichment consumer last *tried* this reply — written on every
     *  attempt, success or not (tech-debt #8, archived to
     *  `docs/archive/tech-debt-resolved-2026H1.md`). Distinct from `aiStatus`,
     *  which records the outcome.
     *
     *  Load-bearing for the reconciliation sweep, which orders its work queue by
     *  this field ascending (least-recently-attempted first). Without it the
     *  sweep would re-read the same first N `pending` docs every pass and never
     *  reach the rest — one permanently-stuck reply would starve everything
     *  behind it. Rotating on attempt makes the queue fair. */
    aiAttemptedAt: TimestampSchema.optional(),
    aiSummary: z.string().optional(),
    aiLabels: z.array(z.string()).optional(),
    /** Fallback transcript, written by the (deferred) Vox Pop producer only
     *  when Antiphony's optional transcription service is off. The composed
     *  read prefers `AudioEmbedView.transcript` (Antiphony-first) and falls
     *  back to this — see `composeReplyViews`. */
    transcription: z.string().optional(),
    sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional(),
    /** Must match the widened enum in `ReplyRecordSchema.energyLevel`. */
    energyLevel: z.enum(['High', 'Low', 'Neutral']).optional(),
    engagementScore: z.number().min(1).max(10).optional(),
    /** Inbox triage state, owned by the prompt author. `'archived'` hides the
     *  reply from the default inbox but does NOT delete the Antiphony post —
     *  archiving is app-layer policy, not protocol moderation. Absent ⇒ live. */
    status: z.enum(['live', 'archived']).nullable().optional(),
    /** When the prompt author marked this reply read. Absent ⇒ unread; the
     *  composed view exposes `isRead = !!readAt`. Read-state is per-recipient,
     *  and a reply has exactly one recipient (the thread-root author), so a
     *  single timestamp on the reply's own doc suffices — no per-viewer keying.
     *  Nullable+optional (like `displayName`): un-archiving / marking unread may
     *  merge-write `null` rather than omit, and Zod `.optional()` rejects null. */
    readAt: TimestampSchema.nullable().optional(),
});
export type ReplyAppEnrichmentRecord = z.infer<typeof ReplyAppEnrichmentRecordSchema>;

/**
 * Per-viewer CRM enrichment about a target person, owned by the viewing
 * creator. Stored at `enrichments/people/items/{viewerUid}_{targetUid}` —
 * the tier-2 enrichment namespace, served by the BFF's closed `/api/v1/people`
 * routes (NOT the platform), so self-hosters see clean canonical records
 * without phantom CRM/identity fields. See `specs/data-separation.md` § 3 and
 * `specs/archive/people-enrichment-split.md`.
 *
 * `id` is the composite `${viewerUid}_${targetUid}` (Option D in the split
 * spec): immutable across handle renames, and per-viewer scoped — Alice's
 * notes about @bob and Charlie's notes about @bob live in different docs.
 *
 * Lifts/replaces the legacy per-handle `users/{viewerUid}/crm/{handle}`
 * store (migrated by `scripts/migrate-crm-notes-to-enrichments.ts`).
 */
export const PersonEnrichmentRecordSchema = z.object({
    /** Composite key `${viewerUid}_${targetUid}`. */
    id: z.string(),

    /**
     * Per-viewer display label for the target — what the creator calls this
     * person in their own CRM.
     *
     * NOT a profile edit. `users/{targetUid}` belongs to the target, and a
     * caller-ID voicemail mints one with `handle: ''` (`ensureUserForPhone`),
     * so without this every phone replier renders as "Anonymous" and a roster
     * of them is indistinguishable. The viewer names their own contact; the
     * label is viewer-scoped by the composite doc id and never propagates to
     * the canonical tier or to any other viewer.
     *
     * Empty string means "no label" (that's how a cleared field arrives from
     * the merge-write), so read paths should treat '' and absent the same.
     * See `specs/future/contact-creation.md` § 5.
     */
    displayName: z.string().optional(),

    /** Per-viewer CRM notes about the target. */
    notes: z.string().optional(),
    /** Per-viewer freeform tags about the target. */
    tags: z.array(z.string().max(64)).max(50).optional(),

    // === Identity-merge: alias set ===
    //
    // Other identifiers the viewer has declared to be the SAME person as
    // this entry's `targetUid`. vCard/URI-aligned: each entry is a
    // scheme-prefixed identifier, so one field generalizes across networks
    // AND across the future contact-sync import (which carries phone/email):
    //   "uid:<firebaseUid>" | "did:plc:…" | "handle:bob.bsky.social"
    //   | "tel:+15551234567" | "mailto:x@example.com"
    // Mirrors vCard 4.0's `UID` + `CLIENTPIDMAP`/`PID` source-tracking
    // (RFC 6350) — the standard answer to "the same person from multiple
    // sources". See `specs/people-lexicon-prior-art.md`. The People
    // read-path collapses any replier whose "uid:<uid>" appears here into
    // this primary entry. Empty until the merge feature is used.
    aliases: z.array(z.string().max(256)).max(50).optional(),

    lastUpdated: TimestampSchema.optional(),
});
export type PersonEnrichmentRecord = z.infer<typeof PersonEnrichmentRecordSchema>;

/**
 * The author uid a telephony voicemail is attributed to when the caller
 * withholds caller ID. Unlike a real caller — whom `ensureUserForPhone` mints a
 * `users/{uid}` doc for — this is a shared literal with **no `users/` doc**: an
 * unknown number can't be resolved to a person.
 *
 * It is a cross-service protocol value: telephony (`ivr-service.ts`) produces it
 * as the reply author, and the BFF's People projection recognizes it to render
 * an "Anonymous" row rather than silently dropping the reply at profile
 * hydration (a uid with no doc otherwise hydrates to nothing). Kept here so both
 * services agree on the exact string.
 */
export const ANONYMOUS_REPLIER_UID = 'guest_sip';

/**
 * SIP Enrichment data stored in `users/{uid}/enrichment/sip`.
 */
export const SipEnrichmentSchema = z.object({
    sipUri: z.string(),
    sipUsername: z.string(),
    sipSecret: z.string(),
    provider: z.enum(['twilio', 'plivo', 'internal']),
});
export type SipEnrichment = z.infer<typeof SipEnrichmentSchema>;

/** Shared vs. dedicated forwarding number. See `CallForwardingConfigSchema`. */
export const NumberKindSchema = z.enum(['shared', 'dedicated']);
export type NumberKind = z.infer<typeof NumberKindSchema>;

/** The legacy `tier` value for a number kind. Transitional; see `CallForwardingConfigSchema.tier`. */
export function legacyTierFor(kind: NumberKind): 'free' | 'paid' {
    return kind === 'dedicated' ? 'paid' : 'free';
}

/**
 * The number kind a forwarding config or request carries, under either name.
 * `numberKind` wins; a legacy `tier: 'paid'` is dedicated; anything else,
 * including neither, is shared — the only kind that buys nothing. Transitional.
 */
export function numberKindOf(value: { numberKind?: unknown; tier?: unknown }): NumberKind {
    const parsed = NumberKindSchema.safeParse(value.numberKind);
    if (parsed.success) return parsed.data;
    return value.tier === 'paid' ? 'dedicated' : 'shared';
}

/**
 * Fill `numberKind` from a legacy `tier` on a payload that may predate the
 * rename, for `z.preprocess` ahead of a schema that requires it. Transitional.
 */
export function withNumberKind(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return value;
    const record = value as Record<string, unknown>;
    return { ...record, numberKind: numberKindOf(record) };
}

/**
 * Call forwarding configuration stored in `users/{uid}/private_data/call_forwarding`.
 * Tracks the user's PSTN forwarding setup for routing missed calls to VoxPop IVR.
 */
export const CallForwardingConfigSchema = z.object({
    /** User's personal phone number (E.164) */
    phoneNumber: z.string(),
    /** Line type from Twilio Lookup v2 */
    lineType: z.string().nullable(),
    /** Carrier name from Twilio Lookup v2 */
    carrier: z.string().nullable(),
    /**
     * Which number calls forward to: `shared` is the one Twilio number every
     * user shares (routed on ForwardedFrom), `dedicated` is a number bought for
     * this user (routed on the called number).
     */
    numberKind: NumberKindSchema,
    /**
     * @deprecated The old name for `numberKind` (`free` = shared, `paid` =
     * dedicated), which read like a plan and was confused with
     * `UserRecord.tier`. Still written and returned while deployed clients and
     * the stored rows move over; removed by the follow-up migration. Read
     * `numberKind`, or {@link withNumberKind} for a payload that may predate it.
     */
    tier: z.enum(['free', 'paid']).optional(),
    /** The VoxPop Twilio number calls forward to (E.164) */
    voxpopNumber: z.string(),
    /** Twilio Phone Number SID (paid tier only) */
    twilioNumberSid: z.string().nullable().optional(),
    /** Forwarding verification state */
    verificationStatus: z.enum(['pending', 'verifying', 'verified', 'failed']).default('pending'),
    /** Last verification attempt timestamp */
    lastVerificationAt: TimestampSchema.optional(),
    /** Number of verification attempts */
    verificationAttempts: z.number().default(0),
    /** Reason for verification failure */
    failureReason: z.string().nullable().optional(),
    /** Whether call forwarding is active */
    enabled: z.boolean().default(false),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
});
export type CallForwardingConfig = z.infer<typeof CallForwardingConfigSchema>;

/**
 * Connector-config primitive (Plan B). The uniform control-plane record for a
 * connector's per-owner settings. The core owns the *envelope* (ownership,
 * enabled, status, timestamps) and treats `settings` as an opaque,
 * connector-specific blob — the connector app validates its own settings shape
 * on read. Secrets are never stored here; `secretRef` points into a secret
 * store. Stored at `connector_configs/{ownerId}/items/{connectorType}`.
 *
 * See `specs/plan-b-connector-boundaries.md`.
 */

/**
 * Known connector types. An allowlist (not a free string) so the core can
 * enforce "connectorType is known" at the envelope boundary. Extend as
 * connectors are added.
 */
export const ConnectorTypeSchema = z.enum(['telephony']);
export type ConnectorType = z.infer<typeof ConnectorTypeSchema>;

/**
 * Connector-reported status. `state` is a coarse lifecycle the control-plane UI
 * can render generically; `detail` carries a connector-specific human string
 * (e.g. a verification failure reason).
 */
export const ConnectorStatusSchema = z.object({
    /** Coarse, generic lifecycle the control-plane UI can render without
     * connector-specific knowledge. */
    state: z.enum(['unconfigured', 'pending', 'active', 'error', 'disabled']).default('unconfigured'),
    detail: z.string().nullable().optional(),
    /** Opaque, connector-specific status detail (e.g. telephony's
     * `{ verificationStatus, verificationAttempts, failureReason }`). Connector-
     * owned like the rest of `status` — never user-writable. Nullable so a doc
     * that stored `data: null` round-trips without a parse error. */
    data: z.record(z.string(), z.unknown()).nullable().optional(),
    updatedAt: TimestampSchema.optional(),
});
export type ConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

export const ConnectorConfigRecordSchema = z.object({
    connectorType: ConnectorTypeSchema,
    /** The owning user. Org-scoping (ownerId as an orgId) is a later step. */
    ownerId: z.string(),
    /** Opaque, connector-specific blob. Core does not interpret this. */
    settings: z.record(z.string(), z.unknown()).default({}),
    /** Reference into a secret store (e.g. Secret Manager key). Never a raw secret. */
    secretRef: z.string().nullable().optional(),
    enabled: z.boolean().default(false),
    status: ConnectorStatusSchema.default({ state: 'unconfigured' }),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
});
export type ConnectorConfigRecord = z.infer<typeof ConnectorConfigRecordSchema>;

/**
 * A single screening (allowlist) rule — canonical user-authored config, NOT
 * derived/enriched, so it's owned by core-api (tier 1) like call-forwarding.
 * Stored per-user under `users/{uid}/private_data/screening/rules/{ruleId}`.
 *
 * "Who gets through": `allow` = ring through, `screen` = go async. A
 * time-boxed exception is just an `allow` rule with `expiresAt` set (enforced
 * at read/evaluation time — no scheduler). Under Phase-1 missed-call-only
 * capture these rules are foundational/editable but not yet gating ring-
 * through; they become behavioral at capture-all (Phase 2). See
 * `specs/consumer-call-app.md` § 5.
 */
export const ScreeningRuleRecordSchema = z.object({
    id: z.string(),
    ownerId: z.string(),
    /** The caller number this rule matches (E.164). Format-enforced at the
     *  record level so any writer (API, future contact-sync/callback) can't
     *  persist a malformed number. */
    e164: z.string().regex(/^\+[1-9]\d{6,14}$/, 'Must be an E.164 phone number'),
    /** Display label, e.g. "Mom" / "Delta Airlines". null = unlabeled. */
    label: z.string().nullable().optional(),
    /** `allow` = ring through; `screen` = async voicemail. */
    action: z.enum(['allow', 'screen']),
    /** Provenance. `manual` = user-created; the others are future writers. */
    source: z.enum(['manual', 'contact-sync', 'callback']),
    /** null = permanent; a date = self-expiring exception. */
    expiresAt: TimestampSchema.nullable().optional(),
    createdAt: TimestampSchema,
});
export type ScreeningRuleRecord = z.infer<typeof ScreeningRuleRecordSchema>;

// #endregion

// #region Organization Schemas
// =================================================================================================

/**
 * An Organization (Workspace) that users can be members of.
 */
export const OrganizationRecordSchema = z.object({
    id: z.string(),
    /** Display name of the organization */
    name: z.string().min(3).max(50),
    /** 
     * Unique handle for the organization (e.g. voxpop.com/@mypodcast).
     * Used for public URLs.
     */
    slug: z.string().min(3).max(30).regex(/^[a-z0-9-]+$/),
    /** URL to avatar/logo */
    avatarUrl: httpsUrl().optional(),
    /** External website URL */
    websiteUrl: httpsUrl().optional(),
    /** Description or tagline */
    description: z.string().optional(),
    /** Owner ID (User ID) */
    ownerId: z.string(),
    /** Server timestamp of creation */
    createdAt: TimestampSchema,
    /** Verified domain (e.g., "acme.com") — enables auto-join, enterprise features */
    domain: z.string().nullable().optional(),
    /** Whether the domain has been verified via DNS TXT record */
    domainVerified: z.boolean().default(false),
    /** DNS verification token (stored server-side until verification completes) */
    domainVerificationToken: z.string().optional(),
    /** Billing email — required for paid orgs, where invoices go */
    billingEmail: z.email().nullable().optional(),
    /**
     * The ORG's plan — isolation and feature set. Not `UserRecord.tier` (the
     * individual plan, which is what the paid gates in `docs/features.yaml`
     * check) and not `CallForwardingConfig.tier` (shared vs. dedicated
     * *number*). Three unrelated fields share this name; see
     * `docs/feature-gates.md`.
     *
     * Defaults to `free`. It defaulted to `business` until 2026-08-13, on the
     * reasoning that orgs are a business→enterprise product — but creation is
     * ungated and nothing writes a subscription, so every org ever created
     * carried the entry *paid* tier with no payment behind it. An org-tier gate
     * reading this would have admitted all of them. Billing promotes an org off
     * `free`; nothing else should.
     */
    tier: z.enum(['free', 'pro', 'business', 'enterprise']).default('free'),
    /** Stripe Customer ID */
    stripeCustomerId: z.string().optional(),
    /** Subscription Status */
    subscriptionStatus: z.enum(['active', 'trialing', 'past_due', 'canceled', 'unpaid']).optional(),
});
export type OrganizationRecord = z.infer<typeof OrganizationRecordSchema>;

/**
 * A member of an Organization.
 * Stored in `organizations/{orgId}/members/{userId}`
 */
export const OrganizationMemberRecordSchema = z.object({
    orgId: z.string(),
    userId: z.string(),
    /** Role in the organization */
    role: z.enum(['owner', 'admin', 'member']),
    /** Server timestamp of joining */
    joinedAt: TimestampSchema,
    invitedBy: z.string().optional(),
});
export type OrganizationMemberRecord = z.infer<typeof OrganizationMemberRecordSchema>;

/**
 * An invite to join an Organization.
 * Stored in `organizations/{orgId}/invites/{inviteId}`
 */
export const OrgInviteRecordSchema = z.object({
    id: z.string(),
    orgId: z.string(),
    /** Email the invite was sent to */
    email: z.email(),
    /** Role to assign on acceptance */
    role: z.enum(['admin', 'member']),
    /** User ID of who sent the invite */
    invitedBy: z.string(),
    /** Invite lifecycle status */
    status: z.enum(['pending', 'accepted', 'expired', 'revoked']).default('pending'),
    /** Server timestamp of creation */
    createdAt: TimestampSchema,
    /** When this invite expires */
    expiresAt: TimestampSchema,
});
export type OrgInviteRecord = z.infer<typeof OrgInviteRecordSchema>;

// #endregion
