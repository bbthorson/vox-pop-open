import { z } from 'zod';
import { toProfileViewBasic, type ProfileView } from 'shared/types/views';
import { ProfileView as ProfileViewComponent } from './openapi-components.js';
import type { ReplyAppEnrichmentRecord } from 'shared/types/records';
import { AntiphonyPostViewSchema, type AntiphonyPostView } from './antiphony-post-view.js';
import { resolveReplierIdentities } from './reply-identity.js';
import { replyAppEnrichmentService } from '../adapters/outbound/firebase/reply-app-enrichment-service.js';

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
 * author's PII (phone/email via the full `ProfileView`) are populated ONLY for
 * the thread-root (prompt) owner. Non-owner viewers get the basic (PII-stripped)
 * author and no private cluster — defense-in-depth mirroring `toReplyViewPublic`.
 */
export const ComposedReplyViewSchema = AntiphonyPostViewSchema.extend({
    /** Hydrated reply author. Full `ProfileView` for the prompt owner; the
     *  PII-stripped basic shape (validates against the same schema) otherwise. */
    author: ProfileViewComponent,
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
 * Drop the account-entitlement cluster from a hydrated author.
 *
 * `loadUserProfiles` returns `ProfileView`, which extends `ProfileViewSelf` and
 * therefore carries `tier` (plus its provenance fields). Those describe *the
 * replier's billing relationship with Vox Pop* — they are account-management
 * state, not identity, and the prompt owner reading their inbox has no use for
 * them.
 *
 * This mattered less when `tier` was `.optional()` and usually absent. It now
 * defaults to `'free'` (so gates can't forget to normalise), which would
 * otherwise stamp a tier onto every author in every feed page. Strip at the
 * composition seam, where the owner/non-owner decision already lives — the
 * non-owner branch gets this for free, since `toProfileViewBasic` never had
 * these fields to begin with.
 */
function withoutEntitlement(profile: ProfileView): ProfileView {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const { tier, tierSource, tierGrantedAt, tierGrantedBy, ...rest } =
        profile as ProfileView & Record<'tierSource' | 'tierGrantedAt' | 'tierGrantedBy', unknown>;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return rest as ProfileView;
}

/**
 * Pure merge of relayed posts + pre-fetched identity/enrichment maps into
 * composed views. Exported (kept side-effect-free) for standalone unit coverage
 * — the async `composeRepliesForView` below does the batched Firestore reads
 * and delegates here.
 */
export function composeReplyViews(posts: AntiphonyPostView[], ctx: ComposeContext): ComposedReplyView[] {
    return posts.map((post) => {
        const postId = postIdFromUri(post.uri);
        const enr = ctx.enrichments.get(postId);
        const profile = ctx.identities.get(post.authorId) ?? ({ id: post.authorId } as ProfileView);

        // Transcript is not private (legacy ReplyViewPublic keeps it); everything
        // else in the private cluster is owner-gated.
        const transcription = post.embed?.transcript?.text ?? enr?.transcription;
        const base = {
            ...post,
            author: ctx.isRootAuthor
                ? withoutEntitlement(profile)
                : (toProfileViewBasic(profile) as ProfileView),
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
