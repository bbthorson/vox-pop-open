import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { ComposedReplyViewSchema, composeRepliesForView } from '../../../lib/composed-reply-view.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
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
        'A viewer who does not own the thread root gets only the replies they recorded themselves.',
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

        const qs = new URLSearchParams({ limit: String(effectiveLimit) });
        if (cursor) qs.set('cursor', cursor);

        const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
            c,
            'GET',
            `/api/v1/posts/${encodeURIComponent(postId)}/replies?${qs.toString()}`,
            { actingActor: uid },
        );
        if (!result.ok || !result.data) {
            return c.json(
                result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
                narrowUpstreamStatus(result.status, [401, 404, 503] as const),
            );
        }

        // Owner-tier gating (see `ComposedReplyView`): resolve once per page whether
        // the viewer owns the THREAD ROOT — that's what unlocks the private
        // enrichment cluster + author PII. Every reply carries its thread root in
        // `record.reply.root`, so we read Antiphony's own `viewer.isAuthor` on that
        // root post (not a uid compare — actor↔author mapping stays Antiphony's
        // concern). Any failure ⇒ treated as non-owner: withhold the private
        // cluster, never over-share.
        let isRootAuthor = false;
        const rootUri = result.data.items[0]?.record.reply?.root?.uri;
        if (rootUri) {
            const rootPostId = postIdFromUri(rootUri);
            const rootResult = await callAntiphonyJson<AntiphonyPostView>(
                c,
                'GET',
                `/api/v1/posts/${encodeURIComponent(rootPostId)}`,
                { actingActor: uid },
            );
            isRootAuthor = rootResult.ok && rootResult.data?.viewer?.isAuthor === true;
        }

        // Hearing replies is the prompt author's (`specs/organizations.md` § Who
        // hears replies). Reply spaces are `managing-app`, so Antiphony returns the
        // whole thread to the BFF's tenant read whoever the viewer is, and this is
        // the only place the rule is applied. A non-owner keeps the replies they
        // recorded themselves and nothing else — filtered rather than refused, so a
        // replier's own thread view still works and an outsider learns only that
        // the page was empty. Each reply's `viewer.isAuthor` is Antiphony's answer
        // for the acting actor; a reply without one is withheld.
        const visible = isRootAuthor
            ? result.data.items
            : result.data.items.filter((reply) => reply.viewer?.isAuthor === true);

        const items = await composeRepliesForView(visible, { isRootAuthor });
        return c.json({ success: true as const, data: { items, nextCursor: result.data.nextCursor } }, 200);
    });
}
