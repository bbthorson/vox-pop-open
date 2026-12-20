import { z } from 'zod';
import { AudioPostViewSchema } from 'shared/types/audio';
import { TimestampSchema } from 'shared/types/records';
import { promptAnalyticsFromWire } from 'shared/types/prompt-performance';
import { ProfileViewBasicSchema, ReplierForOwnerSchema } from 'shared/types/views';
import type { PromptView, ReplyView, ProfileViewBasic } from 'shared/types/views';

/**
 * Stream 4 F5 (dashboard read-repoint) adapter: maps the BFF's Antiphony-backed
 * read shapes onto the legacy fat `PromptView`/`ReplyView` the dashboard
 * components still consume.
 *
 * This is a translation SHIM, not a redesign — the vertical-slice plan (see
 * `specs/stream4-forward-plan.md` / `specs/replies-feed-inbox.md`) rewires the
 * dashboard's core read path onto Antiphony *without* touching the ~25
 * components that read `PromptView`/`ReplyView`.
 *
 * **Wire shape.** Deployed Antiphony (`api.antiphony.dev`) is HEADLESS — it
 * returns posts with a flat `authorId`/`authorDid`, NOT a hydrated `author`
 * object (profiles live in the app/BFF, not the protocol). This module used to
 * hand-write that shape as `AntiphonyPostViewSchema`, because
 * `@vox-pop/shared`'s `AudioPostView` still modelled the old nested-`author`
 * shape (stale since #681). That schema is now a re-export of the published
 * `@antiphony/shared` contract, which has always been flat — so the local copy
 * is gone and the two wire schemas below compose the real contract directly.
 *
 * **Identity is app-layer.** With only `authorId`/`authorDid` on the wire, the
 * synthesized `author` carries just the id; handle/displayName/avatar hydration
 * is a separate app-layer concern (not yet wired), so responders render by id
 * for now. The one enrichment Antiphony DOES lift is the transcript
 * (`embed.transcript`), which is carried through.
 *
 * **F4 cluster** (sentiment/AI-summary/moderation/CRM notes) is not on these
 * reads yet — left `undefined` rather than faked, so those surfaces render their
 * empty state until F4 merges the enrichment layer.
 *
 * The exceptions are a prompt's `analytics`: `views`/`.listens` (reach,
 * `specs/prompt-reach-analytics.md` phase 1) and the F4 engagement rollup —
 * `avgEngagementScore`, `sentimentBreakdown` and `enrichment` — which the BFF
 * aggregates from its reply scores and sends on the author's reads only.
 */

// ---------------------------------------------------------------------------
// Wire schemas — what the BFF actually returns: the published Antiphony post
// view, plus the app-layer cluster the BFF composes onto it. The BFF's own
// mirror of these lives in `apps/vox-pop-api/src/lib/antiphony-post-view.ts`
// and `composed-reply-view.ts`; both sides now extend the same contract, so
// "the BFF added a field" is a type error here rather than a silent drop.
// ---------------------------------------------------------------------------

/** The BFF composes prompts with its own `replyCount`/`lastReplyAt` app-state. */
export const PromptSummaryWireSchema = AudioPostViewSchema.extend({
    /**
     * Hydrated prompt author, basic (PII-stripped) projection — the BFF's
     * `resolvePromptAuthors`, mirroring `AntiphonyPromptSummarySchema`.
     *
     * Defaulted rather than required so a response from a BFF that predates
     * author hydration still parses; the default is the same id-only profile
     * this adapter used to synthesize, so an old server degrades to exactly the
     * old behaviour instead of failing the whole read.
     */
    author: ProfileViewBasicSchema.optional(),
    replyCount: z.number().int().min(0).default(0),
    lastReplyAt: TimestampSchema.optional(),
    /**
     * App-layer lifecycle (`PATCH /prompts/:id/status`). Defaulted so an older
     * BFF still parses. Before this was carried, the adapter pinned every
     * prompt to `live`, so archiving succeeded on the server but the dashboard
     * never saw it: the prompt stayed in the list and the button stayed on
     * "Archive".
     */
    status: z.enum(['live', 'archived']).default('live'),
    /**
     * `PATCH /prompts/:id/visibility`. Defaulted so an older BFF still parses,
     * as a prompt it never had a way to unlist.
     */
    visibility: z.enum(['public', 'unlisted']).default('public'),
    /**
     * The organization an org prompt belongs to (`specs/organizations.md` § 3).
     * Every member of it hears the replies, so the reply page names it.
     */
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }).optional(),
    // Reach — `specs/prompt-reach-analytics.md` phase 1. Optional, not
    // defaulted: absent means "never observed", not "seen zero times".
    views: z.number().int().min(0).optional(),
    listens: z.number().int().min(0).optional(),
    /**
     * The F4 engagement rollup — author reads only, absent everywhere else and
     * for a prompt with no replies tied to it yet. Mirrors
     * `PromptEngagementSchema` in the BFF's `antiphony-post-view.ts`.
     */
    engagement: z
        .object({
            avgEngagementScore: z.number().nullable(),
            sentimentBreakdown: z.object({
                positive: z.number().int().min(0),
                neutral: z.number().int().min(0),
                negative: z.number().int().min(0),
            }),
            scored: z.number().int().min(0),
            pending: z.number().int().min(0),
            gated: z.number().int().min(0),
        })
        .optional(),
    blueskyPost: z
        .object({
            postUri: z.string(),
            postCid: z.string(),
            replyUri: z.string(),
            replyCid: z.string(),
            did: z.string(),
            postedAt: z.string(),
            showReplies: z.boolean(),
        })
        .optional(),
});

/**
 * An item of an org's prompt list (`GET /organizations/{orgId}/prompts`): the
 * summary plus the viewer's relation to it, which the dashboard's "Mine and
 * followed" filter reads (`specs/organizations.md` § 3). Optional, so it also
 * parses every other prompt read; checked against the org list alone.
 */
export const OrgPromptSummaryWireSchema = PromptSummaryWireSchema.extend({
    /** The viewer follows this org prompt. */
    following: z.boolean().optional(),
    /** The viewer recorded this org prompt, decided by the BFF from the session. */
    viewerIsAuthor: z.boolean().optional(),
});
type PromptSummaryWire = z.infer<typeof OrgPromptSummaryWireSchema>;

/**
 * The BFF's composed reply view (Stream 4 F4) — Antiphony post + hydrated
 * replier `author` + app-enrichment + read-state. Mirrors
 * `apps/vox-pop-api/src/lib/composed-reply-view.ts::ComposedReplyViewSchema`.
 * The owner-tier private cluster (notes/sentiment/AI + author PII) is only
 * populated by the BFF when the viewer owns the thread root, so every field
 * past the base post is optional here.
 */
export const ComposedReplyViewWireSchema = AudioPostViewSchema.extend({
    // What the BFF sends: the public profile plus a handle-less replier's contact
    // details. Parsing it as the wide `ProfileViewSchema` filled in defaults
    // (`tier: 'free'`, `unreadReplyCount: 0`) the server never sent.
    author: ReplierForOwnerSchema,
    viewerDisplayName: z.string().optional(),
    transcription: z.string().optional(),
    isRead: z.boolean().optional().default(false),
    status: z.enum(['live', 'archived']).optional().default('live'),
    notes: z.string().optional(),
    sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional(),
    energyLevel: z.enum(['High', 'Low', 'Neutral']).optional(),
    engagementScore: z.number().min(1).max(10).optional(),
    aiSummary: z.string().optional(),
    aiLabels: z.array(z.string()).optional(),
    // `gated` (owner not on Creator Pro) was missing, so every gated reply failed
    // this parse and dropped out of the web inbox. The wire contract test now
    // holds this list to the BFF's.
    aiStatus: z.enum(['pending', 'complete', 'error', 'skipped_too_short', 'gated']).optional(),
});
type ComposedReplyViewWire = z.infer<typeof ComposedReplyViewWireSchema>;

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

/**
 * Recover a post id from its `at://` uri (the id is the last path segment) —
 * matches the BFF's own `postIdFromUri` and Antiphony's `posts.ts`.
 */
export function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

/**
 * Antiphony waveform peaks are normalized 0–100; the legacy audio player
 * expects 0–1. Returns undefined (not an empty array) when absent so the
 * player falls back to its no-waveform rendering.
 */
function normalizeWaveform(peaks: number[] | undefined): number[] | undefined {
    return peaks?.map((n) => n / 100);
}

/**
 * Synthesize a `ProfileViewBasic` from the flat wire identity. Only `id` is
 * populated; every other `ProfileViewBasic` field is optional, so `{ id }` is a
 * valid (if minimal) profile.
 *
 * **This is now a fallback, not the normal path.** It used to be how every
 * prompt author was built, on the note that "handle hydration is app-layer and
 * not wired yet" — and the consequence was that `author.handle` was *always*
 * undefined, so apps/web's `shareTarget()` fell through to `author.id` and
 * published `/@<uid>/<postId>` share links. Nothing resolves a uid
 * (`GET /api/v1/resolve/:handle` matches a handle or an org slug), so those
 * links 404'd and neither the OG card nor the oEmbed unfurl ever rendered.
 * The BFF hydrates the author on every composed prompt read now; this remains
 * only for a response that arrives without one.
 */
function authorFromId(authorId: string): ProfileViewBasic {
    return { id: authorId };
}

/**
 * `PromptSummaryWire` → `PromptView`. Antiphony's `record.title` is the headline
 * and `record.text` is the body, matching the legacy `PromptRecord`
 * `title`/`description` split.
 */
export function promptSummaryToPromptView(v: PromptSummaryWire): PromptView {
    const postId = postIdFromUri(v.uri);
    return {
        uri: v.uri,
        cid: v.cid,
        // The BFF hydrates this now (`lib/prompt-author.ts`). The synthesized
        // id-only profile is the fallback for a response without it — see the
        // schema note above, and `authorFromId`'s own.
        author: v.author ?? authorFromId(v.authorId),
        replyCount: v.replyCount,
        likeCount: 0,
        lastReplyAt: v.lastReplyAt,
        // Unlisted = off the author's public profile, still open by link. The
        // capture page reads it for `noindex`, the dashboard for its toggle.
        visibility: v.visibility,
        ...(v.organization ? { organization: v.organization } : {}),
        ...(v.following !== undefined ? { following: v.following } : {}),
        ...(v.blueskyPost ? { blueskyPost: v.blueskyPost } : {}),
        // Transcript is the one enrichment Antiphony lifts into the embed view.
        transcription: v.embed?.transcript?.text,
        // Carried for the prompt OG card's "0:12 voice prompt" line — already
        // on this response, so it costs nothing to keep.
        durationMs: v.embed?.durationMs,
        // Time-coded captions for the share video. Same transcript as
        // `transcription`, with its timing kept.
        transcriptSegments: v.embed?.transcript?.segments,
        // Whether those captions are still coming — the share video waits on it.
        transcriptStatus: v.embed?.processing?.transcribe,
        // The org list says it outright; elsewhere Antiphony's viewer state does.
        viewerIsAuthor: v.viewerIsAuthor ?? v.viewer?.isAuthor,
        record: {
            id: postId,
            authorId: v.authorId,
            orgId: v.organization?.id ?? null,
            // An untitled prompt promotes its body to the headline, and then
            // has no separate body: carrying `text` as the description too
            // printed the same words twice, as the h1 and again as the lede
            // under it. The embed (apps/embed `App.tsx`) already split it this
            // way.
            title: v.record.title ?? v.record.text,
            description: v.record.title ? v.record.text : undefined,
            createdBy: v.authorId,
            audioUrl: v.embed?.url ?? '',
            // Antiphony post uri doubles as the atproto uri (it IS an at:// ref).
            atprotoUri: v.uri.startsWith('at://') ? v.uri : undefined,
            createdAt: v.record.createdAt,
            status: v.status,
            waveformPeaks: normalizeWaveform(v.embed?.waveform),
        },
        // Reach (phase 1 of `specs/prompt-reach-analytics.md`) and the F4
        // engagement rollup. Moderation / aiSummary / aiLabels / tags are still
        // absent from these reads.
        //
        // The whole `analytics` object stays undefined when nothing has been
        // observed, so a prompt that predates the counters renders "not
        // tracked" rather than a zero it never earned. `PromptDetailPanel`
        // discriminates the two with `replyCount` — see the spec's § 10.
        analytics: promptAnalyticsFromWire(v),
    };
}

/**
 * `ComposedReplyViewWire` (BFF, kind=reply) → `ReplyView`. `viewerUid` fills the
 * `recipient` slot: in the dashboard the viewer IS the prompt owner (the reply
 * recipient), and the composed view carries no recipient of its own.
 *
 * Stream 4 F4 lit up the previously-stubbed slots: `author` is the BFF's
 * hydrated replier profile (was id-only), and the enrichment cluster
 * (read-state, sentiment/AI, notes, inbox status) is folded off the wire. These
 * are only populated by the BFF for the thread-root owner; a non-owner read
 * leaves them at their empty defaults (unread, no sentiment/notes).
 */
export function antiphonyReplyToReplyView(v: ComposedReplyViewWire, viewerUid: string): ReplyView {
    const postId = postIdFromUri(v.uri);
    // A reply always carries `reply.root` (the prompt at the top of the thread)
    // and `reply.parent` (the post directly answered). The legacy flat
    // `promptId` is the thread root.
    const promptId = v.record.reply?.root?.uri ? postIdFromUri(v.record.reply.root.uri) : '';
    const durationMs = v.embed?.durationMs;
    return {
        author: v.author,
        ...(v.viewerDisplayName ? { viewerDisplayName: v.viewerDisplayName } : {}),
        recipient: authorFromId(viewerUid),
        duration: durationMs !== undefined ? durationMs / 1000 : undefined,
        isRead: v.isRead,
        readBy: [],
        isDeleted: false,
        // BFF already resolved Antiphony-first transcript into `v.transcription`;
        // fall back to the embed's for older/relay shapes.
        transcription: v.transcription ?? v.embed?.transcript?.text,
        sentiment: v.sentiment,
        energyLevel: v.energyLevel,
        engagementScore: v.engagementScore,
        aiSummary: v.aiSummary,
        aiLabels: v.aiLabels,
        aiStatus: v.aiStatus,
        notes: v.notes,
        record: {
            id: postId,
            promptId,
            authorId: v.authorId,
            audioUrl: v.embed?.url ?? '',
            createdAt: v.record.createdAt,
            status: v.status,
            waveformPeaks: normalizeWaveform(v.embed?.waveform),
            audioDurationSec: durationMs !== undefined ? Math.round(durationMs / 1000) : undefined,
        },
        // enhancedAudio* left undefined — that cluster was deliberately dropped
        // from the F4 record (audio-artifact storage is a still-open decision;
        // see ReplyAppEnrichmentRecord doc). The socialVideo* cluster that used
        // to be named here was deleted outright on 2026-08-31, feature and all.
    };
}
