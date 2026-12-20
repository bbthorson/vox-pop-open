import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@hono/zod-openapi';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import {
    errorResponse,
    jsonResponse,
} from '../../../lib/openapi-envelopes.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import {
    clearPromptBlueskyPost,
    getOrgPromptOwnership,
    getPromptAppState,
    setPromptBlueskyPost,
    setPromptBlueskyShowReplies,
} from '../../../lib/ports/bindings.js';

/**
 * `/api/v1/prompts/{postId}/bluesky-post` — persistence for a creator's
 * Bluesky two-post thread (`specs/future/bluesky-posting.md` § 2.4).
 *
 * The OAuth session and PDS writes live on `apps/web` (beside sign-in). These
 * routes only record, toggle, or clear the resulting post URIs/CIDs in
 * `prompt_app_state`, always checking prompt ownership first.
 */

const AtUriSchema = z.string().regex(/^at:\/\/did:[a-z]+:[a-zA-Z0-9._:%-]+\/app\.bsky\.feed\.post\/[a-zA-Z0-9._~-]+$/, {
    message: 'Must be an app.bsky.feed.post AT-URI',
});

const SetBlueskyPostBodySchema = z.object({
    postUri: AtUriSchema,
    postCid: z.string().min(1).max(256),
    replyUri: AtUriSchema,
    replyCid: z.string().min(1).max(256),
    did: z.string().regex(/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/, { message: 'Must be a valid DID' }),
    postedAt: z.string().datetime(),
});

const PatchBlueskyPostBodySchema = z.object({
    showReplies: z.boolean(),
});

const PromptIdParamSchema = z.object({
    postId: z.string().min(1).openapi({ description: 'The prompt post id' }),
});

const BlueskyPostResponseSchema = z.object({
    postUri: z.string(),
    postCid: z.string(),
    replyUri: z.string(),
    replyCid: z.string(),
    did: z.string(),
    postedAt: z.string(),
    showReplies: z.boolean(),
});

export function registerPromptBlueskyRoute(app: OpenAPIHono): void {
    const putRoute = createAppRoute({
        method: 'put',
        path: '/{postId}/bluesky-post',
        tags: ['Prompts'],
        operationId: 'setPromptBlueskyPost',
        summary: 'Record the Bluesky thread posted for a prompt',
        description:
            'Stores the URIs/CIDs of the creator’s two-post Bluesky thread on a personal prompt. ' +
            'Org prompts are rejected (`specs/future/bluesky-posting.md` § 5).',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: {
            params: PromptIdParamSchema,
            body: { content: { 'application/json': { schema: SetBlueskyPostBodySchema } } },
        },
        responses: {
            200: jsonResponse(BlueskyPostResponseSchema, 'Bluesky post recorded'),
            400: errorResponse('Invalid request body or id names a reply'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Not your prompt, or prompt belongs to an organization'),
            404: errorResponse('Prompt not found'),
        },
    });

    app.openapi(putRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const body = c.req.valid('json');

        const owned = await checkPromptOwnership(c, postId, uid);
        if (!owned.ok) {
            const message = {
                not_found: 'Prompt not found',
                not_author: 'You can only post your own prompts to the Atmosphere',
                not_a_prompt: 'Only a prompt can be linked to a Bluesky post, not a reply',
            }[owned.reason];
            return c.json(errorEnvelope(c, message), owned.status);
        }

        const orgOwnership = await getOrgPromptOwnership(postId);
        if (orgOwnership) {
            return c.json(
                errorEnvelope(c, 'Organization prompts cannot be posted from a personal account'),
                403,
            );
        }

        await setPromptBlueskyPost(postId, body);
        return c.json({ success: true as const, data: { ...body, showReplies: true } }, 200);
    });

    const patchRoute = createAppRoute({
        method: 'patch',
        path: '/{postId}/bluesky-post',
        tags: ['Prompts'],
        operationId: 'updatePromptBlueskyPost',
        summary: 'Toggle displaying Bluesky replies on a prompt page',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: {
            params: PromptIdParamSchema,
            body: { content: { 'application/json': { schema: PatchBlueskyPostBodySchema } } },
        },
        responses: {
            200: jsonResponse(BlueskyPostResponseSchema, 'Bluesky post settings updated'),
            400: errorResponse('Invalid request body or id names a reply'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Not your prompt'),
            404: errorResponse('Prompt or Bluesky post not found'),
        },
    });

    app.openapi(patchRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');
        const { showReplies } = c.req.valid('json');

        const owned = await checkPromptOwnership(c, postId, uid);
        if (!owned.ok) {
            const message = {
                not_found: 'Prompt not found',
                not_author: 'You can only update your own prompts',
                not_a_prompt: 'Only a prompt has Bluesky reply settings, not a reply',
            }[owned.reason];
            return c.json(errorEnvelope(c, message), owned.status);
        }

        const state = await getPromptAppState(postId);
        if (!state.blueskyPost) {
            return c.json(errorEnvelope(c, 'This prompt has not been posted to the Atmosphere'), 404);
        }

        await setPromptBlueskyShowReplies(postId, showReplies);
        return c.json(
            { success: true as const, data: { ...state.blueskyPost, showReplies } },
            200,
        );
    });

    const deleteRoute = createAppRoute({
        method: 'delete',
        path: '/{postId}/bluesky-post',
        tags: ['Prompts'],
        operationId: 'clearPromptBlueskyPost',
        summary: 'Clear the stored Bluesky post reference for a prompt',
        middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
        request: {
            params: PromptIdParamSchema,
        },
        responses: {
            200: jsonResponse(z.null(), 'Bluesky post reference cleared'),
            400: errorResponse('Id names a reply, not a prompt'),
            401: errorResponse('Not authenticated'),
            403: errorResponse('Not your prompt'),
            404: errorResponse('Prompt not found'),
        },
    });

    app.openapi(deleteRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');

        const owned = await checkPromptOwnership(c, postId, uid);
        if (!owned.ok) {
            const message = {
                not_found: 'Prompt not found',
                not_author: 'You can only remove Bluesky posts from your own prompts',
                not_a_prompt: 'Only a prompt has a Bluesky post reference, not a reply',
            }[owned.reason];
            return c.json(errorEnvelope(c, message), owned.status);
        }

        await clearPromptBlueskyPost(postId);
        return c.json({ success: true as const, data: null }, 200);
    });
}
