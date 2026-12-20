import { z } from 'zod';
// The registered (named) variants, not the raw shared schemas — see
// `openapi-components.ts`. They parse identically; the only difference is that
// each renders as a `$ref` instead of being inlined at every use site.
import { PostRecordPublic, AudioEmbedView, ViewerState, ProfileViewBasic } from './openapi-components.js';
import { AudioPostViewSchema } from 'shared/types/audio';
import { TimestampSchema } from 'shared/types/records';

/**
 * Recover a post id from its `at://` uri. Defined in `space-uri.ts`, the one
 * module that builds and parses URIs (the space URI format may change before
 * the Spaces beta), and re-exported here for the many callers that already
 * import it alongside the post view.
 */
export { postIdFromUri } from './space-uri.js';

/**
 * The wire shape Antiphony (`api.antiphony.dev`) returns for a hydrated post
 * view, as the BFF relays it — **the published `AudioPostViewSchema` from
 * `@antiphony/shared`**, re-registered here under an OpenAPI component name.
 *
 * This file used to hand-write that schema, because `@vox-pop/shared`'s copy
 * was stale: it still modelled a nested `author` object, while Antiphony is
 * headless (user profiles live in the calling app, not the protocol) and
 * returns a flat `authorId`/`authorDid`. That copy is now a re-export of the
 * published contract, which has always carried the flat identity — so the
 * reason for a second hand-written schema is gone, and this is the contract
 * itself rather than a description of it. `packages/bff-client`'s mirror of
 * this schema was deleted in the same change.
 *
 * What is still local is the `.extend()` below, and only that: it swaps the
 * three sub-schemas for their **registered (named) variants** from
 * `openapi-components.ts`, so each renders as a `$ref` instead of being
 * inlined at every use site. They parse identically — `.openapi()` returns a
 * new schema that validates the same way — so this changes the generated
 * document, never the validation.
 */
export const AntiphonyPostViewSchema = AudioPostViewSchema.extend({
    record: PostRecordPublic,
    embed: AudioEmbedView.optional(),
    viewer: ViewerState,
}).openapi('AntiphonyPostView');
export type AntiphonyPostView = z.infer<typeof AntiphonyPostViewSchema>;

/**
 * The composed prompt view the BFF returns for list/single-get: an Antiphony
 * post plus the BFF's own `replyCount`/`lastReplyAt`/`status` app-state. The
 * honest replacement for `@vox-pop/shared`'s stale `PromptSummaryViewSchema`
 * (which carries the nested `author`); mirrors bff-client's `PromptSummaryWireSchema`.
 *
 * `status` is app-layer lifecycle, NOT a protocol field — see
 * `prompt-app-state.ts` for why archiving never touches the Antiphony record.
 */
// `.extend()` of a registered schema renders as `allOf: [{$ref AntiphonyPostView}, {…}]`,
// so the base is referenced rather than copied and the "prompt summary IS a post
// view, plus app state" relationship survives into the document.
/** See `AntiphonyPromptSummarySchema.engagement`. */
const PromptEngagementSchema = z
    .object({
        /** Mean 1–10 score of scored replies; `null` when none are scored. */
        avgEngagementScore: z.number().nullable(),
        sentimentBreakdown: z.object({
            positive: z.number().int().min(0),
            neutral: z.number().int().min(0),
            negative: z.number().int().min(0),
        }),
        /** Replies whose enrichment completed. */
        scored: z.number().int().min(0),
        /** Replies still waiting on a transcript or the scorer. */
        pending: z.number().int().min(0),
        /** Replies not scored because the owner is not on Creator Pro. */
        gated: z.number().int().min(0),
    })
    .openapi('PromptEngagement');

/**
 * The organization a prompt belongs to (`specs/organizations.md` § 3). Sent on
 * every read of an org prompt, the anonymous one included: the reply page must
 * say "Your reply goes to Acme's team", because every member of the org hears
 * it. Name and slug only: what a replier is told, and where the org's public
 * profile is.
 */
export const PromptOrganizationSchema = z
    .object({
        id: z.string(),
        name: z.string(),
        slug: z.string(),
    })
    .openapi('PromptOrganization');

export const AntiphonyPromptSummarySchema = AntiphonyPostViewSchema.extend({
    /**
     * The flat `authorId` hydrated to a Vox Pop identity — always the basic,
     * PII-stripped projection, because a prompt is a public artifact (see
     * `prompt-author.ts`).
     *
     * Required, not optional. `handle` is what every share link, OG card and
     * oEmbed lookup is built from, and leaving hydration to the client is what
     * published `/@<uid>/<postId>` links that resolve to nothing. An author with
     * no `users` row composes as the id-only profile rather than being absent,
     * so the field is always there to read.
     *
     * Declared as `ProfileViewBasic`, which is what is sent. It used to declare
     * the full self-tier `ProfileView` (phone, email, badge counters) and rely
     * on the handler narrowing it, so the contract on a public route promised
     * fields that must never be on it.
     */
    author: ProfileViewBasic,
    replyCount: z.number().int().min(0).default(0),
    lastReplyAt: TimestampSchema.optional(),
    status: z.enum(['live', 'archived']).default('live'),
    /**
     * `unlisted`: the author keeps this prompt off their public profile
     * (`PATCH /prompts/{postId}/visibility`). Not private: anyone with the link
     * reads it, which is why it is on every read rather than the author's only.
     */
    visibility: z.enum(['public', 'unlisted']).default('public'),
    /**
     * Reach — `specs/prompt-reach-analytics.md` phase 1. App-layer counts of how
     * an audience behaved toward the post, which is why they compose on HERE
     * rather than arriving from Antiphony: per CLAUDE.md's boundary test, the
     * platform holds facts about the bytes and the app holds facts about the
     * audience.
     *
     * `.optional()` and NOT `.default(0)`: absent means "never observed", which
     * a prompt published before the counters existed genuinely is. Defaulting
     * would tell its owner it was seen zero times.
     */
    views: z.number().int().min(0).optional(),
    listens: z.number().int().min(0).optional(),
    /**
     * The prompt `analytics` rollup (F4): its replies' AI scores, aggregated on
     * read from `reply_enrichments` (migration 0011). App-layer judgement about
     * the audio, not a fact about it, so composed here rather than upstream.
     *
     * **Author-only.** Composed on `GET /prompts` (the viewer's own list) and on
     * `GET /prompts/{postId}` when the viewer is the author; absent on every
     * public read. Absent also means "no reply has been tied to this prompt
     * yet", which a prompt with no replies genuinely is.
     */
    engagement: PromptEngagementSchema.optional(),
    /**
     * Present exactly when the prompt is an organization's. Every member of the
     * org hears its replies, so a page that takes a reply says so. Composed on
     * `GET /prompts/{postId}`; the org's own list leaves it out (its reader
     * knows the org).
     */
    organization: PromptOrganizationSchema.optional(),
    /**
     * The creator's Bluesky two-post thread (`specs/future/bluesky-posting.md`).
     * Present on both owner and public reads so the prompt page can show the
     * thread's replies when `showReplies` is true.
     */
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
        .optional()
        .openapi('PromptBlueskyPost'),
}).openapi('AntiphonyPromptSummary');
