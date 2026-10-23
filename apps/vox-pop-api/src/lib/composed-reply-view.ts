import { z } from 'zod';
import { toProfileViewBasic, type ProfileView } from 'shared/types/views';
import { ReplierForOwner as ReplierForOwnerComponent } from './openapi-components.js';
import type { ReplyAppEnrichmentRecord } from 'shared/types/records';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from './antiphony-post-view.js';
import { resolveReplierIdentities } from './reply-identity.js';
import { replyAppEnrichmentService } from './ports/bindings.js';
import { toReplierForOwner } from './contact-pii.js';

/**
 * The composed reply view the BFF returns for thread + inbox reads (Stream 4
 * F4). An Antiphony `AudioPostView` (kind=reply) plus the three app-layer
 * clusters Antiphony is headless about:
 *
 *   1. **Identity** — the flat `authorId` hydrated to a `ProfileView`.
 *   2. **App-enrichment** — sentiment / energy / engagement / AI summary /
 *      private notes / inbox `status`, from `enrichments/replies/items/{postId}`.
 *   3. **Read-state** — `isRead` (derived from the enrichment doc's `readAt`).
 *
 * Transcript is **Antiphony-first**: `embed.transcript` (its optional
 * transcription service) wins; the enrichment record's `transcription` is only
 * a fallback the deferred producer fills when Antiphony transcription is off.
 *
 * Author-tier gating: the private cluster (notes, sentiment, energy,
 * engagement, AI summary/labels/status, inbox `status`, real `isRead`) and the
 * author's contact details (phone/email) are populated ONLY for the thread-root
 * (prompt) owner — and even then not for an author with a handle
 * (`toReplierForOwner`, an allowlist). Non-owner viewers get the basic (PII-stripped)
 * author and no private cluster — defense-in-depth mirroring `toReplyViewPublic`.
 */
export const ComposedReplyViewSchema = AntiphonyPostViewSchema.extend({
    /** Hydrated reply author. `toReplierForOwner` for the prompt owner (public
     *  profile plus contact details of a handle-less replier); the PII-stripped
     *  basic shape (validates against the same schema) otherwise. */
    author: ReplierForOwnerComponent,
    /** Antiphony transcript, falling back to the enrichment record's. */
    transcription: z.string().optional(),
    /** Derived from the enrichment doc's `readAt`. Always false for non-owners. */
    isRead: z.boolean().default(false),
    /** Inbox triage; owner-only. Absent/`'live'` for non-owners. */
    status: z.enum(['live', 'archived']).default('live'),
    // --- App-enrichment cluster (owner-only) ---
    notes: z.string().optional(),
    sentiment: z.enum(['Positive', 'Negative', 'Neutral']).optional(),
    energyLevel: z.enum(['High', 'Low', 'Neutral']).optional(),
    engagementScore: z.number().min(1).max(10).optional(),
    aiSummary: z.string().optional(),
    aiLabels: z.array(z.string()).optional(),
    aiStatus: z.enum(['pending', 'complete', 'error', 'skipped_too_short', 'gated']).optional(),
}).openapi('ComposedReplyView');
export type ComposedReplyView = z.infer<typeof ComposedReplyViewSchema>;

/** Recover a post id from its `at://` uri (last path segment) — matches
 *  Antiphony's own `postIdFromUri` and the enrichment doc key. */
function postIdFromUri(uri: string): string {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

interface ComposeContext {
    identities: Map<string, ProfileView>;
    enrichments: Map<string, ReplyAppEnrichmentRecord>;
    /** Is the viewer the thread-root (prompt) owner? Gates the private cluster + PII. */
    isRootAuthor: boolean;
}

/**
 * Pure merge of relayed posts + pre-fetched identity/enrichment maps into
 * composed views. Exported (kept side-effect-free) for standalone unit coverage
 * — the async `composeRepliesForView` below does the batched database reads
 * and delegates here.
 */
export function composeReplyViews(posts: AntiphonyPostView[], ctx: ComposeContext): ComposedReplyView[] {
    return posts.map((post) => {
        const postId = postIdFromUri(post.uri);
        const enr = ctx.enrichments.get(postId);
        const profile = ctx.identities.get(post.authorId);

        // Transcript is not private (legacy ReplyViewPublic keeps it); everything
        // else in the private cluster is owner-gated.
        const transcription = post.embed?.transcript?.text ?? enr?.transcription;
        const base = {
            ...post,
            // A missing profile (deleted/deactivated author) degrades to id-only.
            author: !profile
                ? { id: post.authorId }
                : ctx.isRootAuthor
                  ? toReplierForOwner(profile)
                  : toProfileViewBasic(profile),
            transcription,
            isRead: ctx.isRootAuthor ? !!enr?.readAt : false,
            status: (ctx.isRootAuthor ? enr?.status : undefined) ?? ('live' as const),
        };
        if (!ctx.isRootAuthor) return base;

        return {
            ...base,
            notes: enr?.notes,
            sentiment: enr?.sentiment,
            energyLevel: enr?.energyLevel,
            engagementScore: enr?.engagementScore,
            aiSummary: enr?.aiSummary,
            aiLabels: enr?.aiLabels,
            aiStatus: enr?.aiStatus,
        };
    });
}

/**
 * Batched-fetch + compose: one `getAll` for identities, one for enrichment docs
 * (never hydrate in a loop), then the pure merge. Used by the thread
 * (`GET /prompts/:id/replies`) and inbox (`GET /replies/feed`) reads.
 */
export async function composeRepliesForView(
    posts: AntiphonyPostView[],
    opts: { isRootAuthor: boolean },
): Promise<ComposedReplyView[]> {
    if (posts.length === 0) return [];
    const [identities, enrichments] = await Promise.all([
        resolveReplierIdentities(posts.map((p) => p.authorId)),
        replyAppEnrichmentService.getForThread(posts.map((p) => postIdFromUri(p.uri))),
    ]);
    return composeReplyViews(posts, { identities, enrichments, isRootAuthor: opts.isRootAuthor });
}
