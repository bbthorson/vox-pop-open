import { z } from 'zod';
import { PostRecordPublicSchema, AudioEmbedViewSchema, ViewerStateSchema } from 'shared/types/audio';
import { FirestoreTimestampSchema } from 'shared/types/records';

/**
 * The REAL wire shape Antiphony (`api.antiphony.dev`) returns for a hydrated
 * post view: a FLAT `authorId`/`authorDid`, NOT the nested `author` object the
 * `@antiphony/shared` `AudioPostView` still models.
 *
 * Antiphony is headless — user profiles live in the calling app (this BFF), not
 * the protocol — so it returns identity as bare ids and the app hydrates them.
 * The shared `AudioPostViewSchema` is stale on this point (only the frozen
 * core-api mirror still produces the nested shape, and it's on the cutover
 * chopping block). This schema is the honest contract the BFF relays — used for
 * the feed route's OpenAPI response doc + relay typing; the dashboard side
 * mirrors it in `packages/web-api/antiphony-view-adapter.ts`.
 *
 * Reuses the shared record/embed/viewer sub-schemas (those DO match the live
 * contract); only the top-level author shape differs.
 */
export const AntiphonyPostViewSchema = z.object({
    uri: z.string(),
    cid: z.string(),
    kind: z.enum(['prompt', 'reply']),
    authorId: z.string(),
    authorDid: z.string().optional(),
    record: PostRecordPublicSchema,
    embed: AudioEmbedViewSchema.optional(),
    viewer: ViewerStateSchema,
});
export type AntiphonyPostView = z.infer<typeof AntiphonyPostViewSchema>;

/**
 * The composed prompt view the BFF returns for list/single-get: an Antiphony
 * post plus the BFF's own `replyCount`/`lastReplyAt` app-state. The honest
 * replacement for `@antiphony/shared`'s stale `PromptSummaryViewSchema` (which
 * carries the nested `author`); mirrors web-api's `PromptSummaryWireSchema`.
 */
export const AntiphonyPromptSummarySchema = AntiphonyPostViewSchema.extend({
    replyCount: z.number().int().min(0).default(0),
    lastReplyAt: FirestoreTimestampSchema.optional(),
});
export type AntiphonyPromptSummary = z.infer<typeof AntiphonyPromptSummarySchema>;
