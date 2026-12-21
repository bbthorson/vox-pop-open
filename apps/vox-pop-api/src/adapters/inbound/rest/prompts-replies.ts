import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { ComposedReplyViewSchema, composeRepliesForView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { getAntiphonyPost, getAntiphonyThread } from '../../../lib/antiphony-client.js';
import { getRemoteThread, remotePostViewToAntiphonyPostView } from '../../../lib/antiphony-remote-posts.js';
import { getOrgPromptOwnership, getOrgRemoteRepliesByUris } from '../../../lib/ports/bindings.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { canHearReplies, orgMemberAccess } from '../../../lib/reply-access.js';
import { jsonResponse, errorResponse } from '../../../lib/openapi-envelopes.js';

// ---------------------------------------------------------------------------
// GET /:postId/replies — thread reads (Stream 4 F2, "read composition")
// ---------------------------------------------------------------------------

const ThreadRepliesResponseSchema = z.object({
    items: z.array(ComposedReplyViewSchema),
    nextCursor: z.string().nullable(),
});

const repliesRoute = createAppRoute({
    method: 'get',
    path: '/{postId}/replies',
    tags: ['Prompts'],
    operationId: 'listPromptReplies',
    summary: 'List replies to a prompt (or another reply) — thread order',
    description:
        "Returns the post's direct replies (posts whose `reply.parent` is this post), oldest first, " +
        'cursor-paginated. Works for any post id, not only prompts — a reply can itself have replies, ' +
        "same as Antiphony's own thread endpoint. Each item is a `ComposedReplyView` (Antiphony post + " +
        'hydrated replier identity + app-enrichment + read-state); the owner-tier private cluster (notes, ' +
        'sentiment/AI, PII, read-state, inbox status) is populated only when the viewer owns the thread root. ' +
        "A member of the root prompt's organization gets every reply without that cluster; any other viewer " +
        'gets only the replies they recorded themselves.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        params: z.object({
            postId: z.string().openapi({ description: 'The parent post id' }),
        }),
        query: z.object({
            limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: '1–100 (default 50)' }),
            cursor: z.string().optional().openapi({ description: 'Pagination cursor — the last reply id from the prior page' }),
        }),
    },
    responses: {
        200: jsonResponse(ThreadRepliesResponseSchema, 'Paginated replies in thread order'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('Parent post not found'),
        502: errorResponse('Antiphony upstream error'),
        503: errorResponse('Antiphony client not configured'),
    },
});

export function registerPromptRepliesRoute(app: OpenAPIHono): void {
    app.openapi(repliesRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const { limit, cursor } = c.req.valid('query');
        const effectiveLimit = limit ?? 50;

        const ownership = await getOrgPromptOwnership(postId);
        if (ownership?.remoteUri) {
            const remoteRes = await getRemoteThread(c, {
                root: ownership.remoteUri,
                limit: effectiveLimit,
                cursor,
            });
            if (!remoteRes.ok) {
                const status = remoteRes.kind === 'invalid' ? 502 : remoteRes.status || 502;
                const message = remoteRes.kind === 'xrpc' ? remoteRes.message : 'Antiphony upstream error';
                return c.json(errorEnvelope(c, message), narrowUpstreamStatus(status, [401, 404, 503] as const));
            }
            const rawReplies = remoteRes.data.replies;
            const attributionMap = await getOrgRemoteRepliesByUris(rawReplies.map((r) => r.uri));
            const replies = rawReplies.map((r) => {
                const attr = attributionMap.get(r.uri);
                return remotePostViewToAntiphonyPostView(r, {
                    authorId: attr?.authorUid ?? 'unknown',
                    authorDid: attr?.authorDid ?? r.authorDid,
                    viewerUid: uid,
                    canReply: false,
                });
            });
            const isRootAuthor = ownership.authorUid === uid;
            const hearsAll = isRootAuthor || canHearReplies(await orgMemberAccess(postId, uid));
            const visible = hearsAll ? replies : replies.filter((reply) => reply.viewer?.isAuthor === true);
            const items = await composeRepliesForView(visible, { isRootAuthor, viewerUid: uid });
            return c.json({ success: true as const, data: { items, nextCursor: remoteRes.data.cursor ?? null } }, 200);
        }

        const result = await getAntiphonyThread(
            c,
            { id: postId, limit: effectiveLimit, cursor },
            { actingActor: uid },
        );
        if (!result.ok || !result.data) {
            return c.json(
                result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
                narrowUpstreamStatus(result.status, [401, 404, 503] as const),
            );
        }

        const replies = result.data.replies as unknown as AntiphonyPostView[];
        const parent = result.data.parent as unknown as AntiphonyPostView | undefined;

        // Owner-tier gating (see `ComposedReplyView`): resolve once per page whether
        // the viewer owns the THREAD ROOT — that's what unlocks the private
        // enrichment cluster + author PII. When `getThread`'s parent is already the
        // root prompt, its `viewer.isAuthor` is authoritative without a second hop;
        // otherwise read the root via `getAntiphonyPost`.
        let isRootAuthor = false;
        let rootPromptId: string | null = null;
        const rootUri = replies[0]?.record.reply?.root?.uri;
        if (parent?.kind === 'prompt' && (!rootUri || postIdFromUri(rootUri) === postIdFromUri(parent.uri))) {
            isRootAuthor = parent.viewer?.isAuthor === true;
            rootPromptId = postIdFromUri(parent.uri);
        } else if (rootUri) {
            const rootPostId = postIdFromUri(rootUri);
            const rootResult = await getAntiphonyPost(c, rootPostId, { actingActor: uid });
            isRootAuthor = rootResult.ok && rootResult.data?.viewer?.isAuthor === true;
            if (rootResult.ok && rootResult.data?.kind === 'prompt') rootPromptId = rootPostId;
        }

        // Who hears replies (`specs/organizations.md` § 3, `lib/reply-access.ts`):
        // the prompt's author, and every member of the prompt's org. Reply spaces
        // are `managing-app`, so Antiphony returns the whole thread to the BFF's
        // tenant read whoever the viewer is, and this is the only place the rule
        // is applied. Anyone else keeps the replies they recorded themselves and
        // nothing else — filtered rather than refused, so a replier's own thread
        // view still works and an outsider learns only that the page was empty.
        // Each reply's `viewer.isAuthor` is Antiphony's answer for the acting
        // actor; a reply without one is withheld. A teammate gets the non-owner
        // view: the replies, not the prompter's notes, scores or contact details.
        const hearsAll =
            isRootAuthor ||
            (rootPromptId !== null && canHearReplies(await orgMemberAccess(rootPromptId, uid)));
        const visible = hearsAll ? replies : replies.filter((reply) => reply.viewer?.isAuthor === true);

        const items = await composeRepliesForView(visible, { isRootAuthor, viewerUid: uid });
        return c.json({ success: true as const, data: { items, nextCursor: result.data.cursor ?? null } }, 200);
    });
}
