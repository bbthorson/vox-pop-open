import { z } from 'zod';
import { BlobRefSchema } from './blob';
import { FirestoreTimestampSchema, httpsUrl } from './records';
import { ProfileViewBasicSchema } from './views';

/**
 * Antiphony canonical audio-post contract (`dev.antiphony.*`).
 *
 * This is the NEW data model from `specs/antiphony-data-model.md`, added
 * ADDITIVELY alongside the legacy `PromptRecord`/`ReplyRecord` (Stream 1).
 * Nothing here touches the old shapes; Vox Pop keeps running on them until the
 * Stream 4 migration deletes the legacy schemas + `com.voxpop.*` lexicons.
 *
 * Mirrors the lexicons in `lexicons/dev/antiphony/`. Key model decisions:
 *  - ONE post collection; `reply` presence discriminates prompt-vs-reply.
 *  - The audio is a standard `embed.audio`; transcript is platform enrichment
 *    (separate record), lifted into the embed *view* at read time.
 *  - "blob" in the lexicon ⇒ a storage ref on the record (`BlobRef`); the view
 *    carries a resolved/signed playback URL.
 *  - Tenancy (`originAppId`) + facets (`authorId`, `orgId`) are storage-layer
 *    indexed fields, NOT part of the public lexicon.
 */

// #region Shared primitives

/**
 * AT Protocol StrongRef — a content-addressed, portable pointer to another
 * record (`com.atproto.repo.strongRef`). Replaces the legacy flat `promptId`.
 */
export const StrongRefSchema = z.object({
    uri: z.string().regex(/^at:\/\/.+/, 'Must be an at:// URI'),
    cid: z.string(),
});
export type StrongRef = z.infer<typeof StrongRefSchema>;

/**
 * Threading pointers for a reply. `root` = the prompt at the top of the
 * thread; `parent` = the post being directly answered. Presence on a post is
 * the prompt-vs-reply discriminator.
 */
export const ReplyRefSchema = z.object({
    root: StrongRefSchema,
    parent: StrongRefSchema,
});
export type ReplyRef = z.infer<typeof ReplyRefSchema>;

// #endregion

// #region Audio embed (record + view)

/**
 * `dev.antiphony.embed.audio` — STORED shape. Holds the audio blob and its
 * render-independent metadata. Does NOT carry the transcript (that's the
 * enrichment record, lifted into the view).
 */
export const AudioEmbedSchema = z.object({
    $type: z.literal('dev.antiphony.embed.audio'),
    /** The audio bytes as a content-addressed storage ref (CID/path). */
    audio: BlobRefSchema,
    /** Duration in MILLISECONDS (platform-wide unit; not seconds). */
    durationMs: z.number().int().min(0).optional(),
    /** User-authored short description (audio analogue of image alt). NOT the transcript. */
    alt: z.string().max(10000).optional(),
    /** Pre-computed waveform peaks (normalized 0–100) for instant rendering. */
    waveform: z.array(z.number().int().min(0).max(100)).max(1000).optional(),
});
export type AudioEmbed = z.infer<typeof AudioEmbedSchema>;

/**
 * One time-coded transcript segment (the audio analogue of a WebVTT cue).
 */
export const TranscriptSegmentSchema = z.object({
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
    text: z.string(),
}).refine((s) => s.endMs >= s.startMs, {
    message: 'endMs must be >= startMs',
    path: ['endMs'],
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

/**
 * A timed transcript: ordered segments + an optional concatenated rollup for
 * consumers that don't need timing. The shape both the enrichment record and
 * the embed view carry.
 */
export const TimedTranscriptSchema = z.object({
    segments: z.array(TranscriptSegmentSchema),
    text: z.string().optional(),
});
export type TimedTranscript = z.infer<typeof TimedTranscriptSchema>;

/**
 * State of one Antiphony audio-enrichment stage. `pending` is the only
 * non-terminal value — the other three all mean "this stage will not change
 * again unless something re-triggers it", which is what makes them safe to
 * branch on without re-polling.
 */
export const ProcessingStageStateSchema = z.enum(['pending', 'ready', 'failed', 'skipped']);
export type ProcessingStageState = z.infer<typeof ProcessingStageStateSchema>;

/**
 * Antiphony's per-stage enrichment status map, carried on the hydrated embed.
 *
 * **This is the authoritative record of enrichment state** — Antiphony's
 * `specs/enrichment-webhooks.md` is explicit that the stage-settled webhook is
 * "a latency optimization over that pull state — never a second source of
 * truth". So the Vox Pop consumer reads *this*, and a webhook (unbuilt) would
 * only tell it when to look.
 *
 * Stages are individually optional: a post only carries the ones it opted into
 * via `processing` on `POST`/`PATCH /api/v1/posts`.
 */
export const ProcessingStateSchema = z.object({
    transcribe: ProcessingStageStateSchema.optional(),
    denoise: ProcessingStageStateSchema.optional(),
    trim: ProcessingStageStateSchema.optional(),
    waveform: ProcessingStageStateSchema.optional(),
});
export type ProcessingState = z.infer<typeof ProcessingStateSchema>;

/**
 * `dev.antiphony.embed.audio#view` — HYDRATED shape. Carries a resolved,
 * playable URL (a signed Storage URL in the centralized deployment) and the
 * transcript lifted from the enrichment record at read time.
 */
export const AudioEmbedViewSchema = z.object({
    $type: z.literal('dev.antiphony.embed.audio#view'),
    url: httpsUrl(),
    durationMs: z.number().int().min(0).optional(),
    // `alt`/`waveform` are copied from the stored embed; keep the same bounds
    // so a view can never carry a larger payload than the record allows.
    alt: z.string().max(10000).optional(),
    waveform: z.array(z.number().int().min(0).max(100)).max(1000).optional(),
    /** Lifted from the transcript enrichment record; absent until transcription completes. */
    transcript: TimedTranscriptSchema.optional(),
    /**
     * Per-stage enrichment status. Absent on posts that opted into no stages.
     *
     * Added 2026-07-20 (tech-debt #8, archived to
     * `docs/archive/tech-debt-resolved-2026H1.md`). Antiphony has always
     * returned this, but
     * this schema didn't model it — and Zod strips unknown keys, so the BFF was
     * silently discarding stage state at its own boundary. Nothing downstream
     * could tell "transcript not requested" from "transcript still pending",
     * which is precisely the distinction the pull-first enrichment consumer
     * branches on.
     */
    processing: ProcessingStateSchema.optional(),
});
export type AudioEmbedView = z.infer<typeof AudioEmbedViewSchema>;

// #endregion

// #region Canonical post record (stored)

/**
 * `dev.antiphony.audio.post` — the single canonical content record, as stored.
 *
 * = the lexicon fields (`text`, `title?`, `embed?`, `reply?`, `langs?`,
 * `selfLabels?`, `createdAt`) PLUS storage-layer indexed fields that are NOT
 * in the public lexicon (`id`, `originAppId`, `authorId`, `authorDid?`,
 * `orgId?`, `kind`). `kind` is denormalized from `reply` presence at write
 * time so "list an author's prompts" is a cheap composite-index query.
 */
export const AudioPostRecordSchema = z.object({
    /** Storage id (rkey/doc id). */
    id: z.string(),

    // --- Tenancy + facets (storage-indexed; NOT in the lexicon) ---
    /** Origin app that created this record — the multi-tenant isolation key. */
    originAppId: z.string(),
    /** Authoring user. A queryable facet, not the tenancy boundary. */
    authorId: z.string(),
    /** Optional AT Protocol identity of the author (facet). */
    authorDid: z.string().optional(),
    /** Optional org context (facet). */
    orgId: z.string().nullable().optional(),
    /** Denormalized from `reply` presence: `reply` set ⇒ 'reply', else 'prompt'. */
    kind: z.enum(['prompt', 'reply']),

    // --- Lexicon fields (public contract) ---
    /** User-authored text (bsky-semantic). May be empty for pure-audio posts. NEVER the transcript. */
    text: z.string().max(3000),
    /** Optional headline; a prompt feature, not the discriminator. */
    title: z.string().max(3000).optional(),
    /** Audio (or other) attachment. Audio posts carry an `AudioEmbed`. */
    embed: AudioEmbedSchema.optional(),
    /** Present iff this post is a reply (StrongRef root + parent). */
    reply: ReplyRefSchema.optional(),
    /** BCP-47 language tags for the text. */
    langs: z.array(z.string()).max(3).optional(),
    /** Author-applied self-label values (content warnings). Simplified from the
     *  lexicon's `com.atproto.label.defs#selfLabels` to the bare value strings. */
    selfLabels: z.array(z.string().max(64)).max(50).optional(),
    createdAt: FirestoreTimestampSchema,
}).refine(
    // `kind` is denormalized from `reply` presence at write time; enforce the
    // invariant so an inconsistent record can't be written or read silently.
    // A reply has `reply` and no `title`; a prompt has neither a `reply`.
    (r) => (r.kind === 'reply' ? !!r.reply && r.title === undefined : !r.reply),
    {
        message: "kind must match reply presence: 'reply' ⇒ reply set & no title; 'prompt' ⇒ no reply",
        path: ['kind'],
    },
);
export type AudioPostRecord = z.infer<typeof AudioPostRecordSchema>;

/**
 * `dev.antiphony.audio.transcript` — platform-enrichment record. Stored in the
 * Antiphony enrichment namespace, referencing the post by StrongRef. Lifted
 * into `AudioEmbedView.transcript` during hydration; never on the post.
 */
export const TranscriptEnrichmentRecordSchema = z.object({
    id: z.string(),
    /** The post whose audio this transcribes. */
    subject: StrongRefSchema,
    transcript: TimedTranscriptSchema,
    /** BCP-47 language tag of the transcript. */
    lang: z.string().optional(),
    /** Model/provider provenance (the generator is a pluggable port). */
    model: z.string().optional(),
    createdAt: FirestoreTimestampSchema,
});
export type TranscriptEnrichmentRecord = z.infer<typeof TranscriptEnrichmentRecordSchema>;

/**
 * `dev.antiphony.actor.profile` — port of `com.voxpop.actor.profile`.
 */
export const ActorProfileRecordSchema = z.object({
    handle: z.string().min(3).max(20).optional(),
    usageIntent: z.string().max(100).optional(),
});
export type ActorProfileRecord = z.infer<typeof ActorProfileRecordSchema>;

// #endregion

// #region Hydrated post view (record + viewer state)

/**
 * Per-viewer relationship to a post, computed from the caller's auth (the
 * bsky `#viewerState` pattern). Lives on the VIEW, never the record.
 *
 * `canReply`/`replyDisabledReason` mirror Antiphony's `computeViewerState`
 * (reply-gating / participant-only sub-threads — see
 * `specs/antiphony-data-model.md` § "Reply gating"): a prompt is repliable by
 * any authenticated viewer; a reply only by its branch participants; an
 * anonymous viewer can't reply to anything. Verified directly against the
 * live `bbthorson/antiphony` repo's `AudioPostService.computeViewerState`.
 */
export const ViewerStateSchema = z.object({
    /** True when the authenticated caller authored this post. */
    isAuthor: z.boolean().default(false),
    /** Whether the caller may reply to this post. Defaults closed, matching Antiphony's `computeViewerState`. */
    canReply: z.boolean().default(false),
    /** Present iff `canReply` is false. */
    replyDisabledReason: z.enum(['unauthenticated', 'not_a_participant']).optional(),
});
export type ViewerState = z.infer<typeof ViewerStateSchema>;

/**
 * The public, hydrated lexicon fields of a post (no storage/tenancy fields,
 * no stored embed — the embed comes hydrated on the view).
 */
export const PostRecordPublicSchema = z.object({
    text: z.string(),
    title: z.string().optional(),
    reply: ReplyRefSchema.optional(),
    langs: z.array(z.string()).optional(),
    selfLabels: z.array(z.string()).optional(),
    createdAt: FirestoreTimestampSchema,
});
export type PostRecordPublic = z.infer<typeof PostRecordPublicSchema>;

/**
 * `AudioPostView` — the hydrated, client-facing shape (the bsky `postView`
 * analogue): record content + author + hydrated embed + per-viewer state.
 * Produced by the (batched) hydrator; the default/public view, with
 * owner-extra arriving via `viewer` + separate authed endpoints, not fat
 * records.
 */
export const AudioPostViewSchema = z.object({
    /** at:// URI (or internal ref) identifying the post. */
    uri: z.string(),
    /** Content CID of the canonical record (see `AudioPostRecordSchema.cid`). */
    cid: z.string(),
    kind: z.enum(['prompt', 'reply']),
    author: ProfileViewBasicSchema,
    record: PostRecordPublicSchema,
    /** Hydrated audio embed (signed URL + lifted transcript). */
    embed: AudioEmbedViewSchema.optional(),
    viewer: ViewerStateSchema,
});
export type AudioPostView = z.infer<typeof AudioPostViewSchema>;

// #endregion
