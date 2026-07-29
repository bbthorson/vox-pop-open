import { OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import {
    getVoicemailRouting,
    setDefaultPrompt,
    setPromptExtension,
    ExtensionTakenError,
    TooManyExtensionsError,
    EXTENSION_PATTERN,
} from '../../outbound/firebase/voicemail-routing.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * Voicemail routing config, mounted at `/api/v1/users/me/voicemail` (Stream 4
 * F7 C). The owner's half of the contract `system-voicemail.ts` reads back to
 * an inbound channel.
 *
 *   GET  /            — the viewer's routing: default prompt + extension map.
 *   PUT  /default     — { promptId: string | null } — where an un-targeted
 *                       voicemail lands. null reverts to the newest-prompt
 *                       fallback.
 *   PUT  /extension   — { promptId, extension: string | null } — give a prompt
 *                       a keypad code, or clear it.
 *
 * There is no settings UI for this yet (it's the "eventually configurable in
 * the web service" half of the F7 C decision). The API ships now because
 * without it the routing has exactly one reachable state — the newest-prompt
 * fallback — and "send this voicemail to *that* prompt", the entire point of
 * the feature, is unreachable and untestable. A future settings screen and the
 * Android app are both clients of these three routes.
 *
 * **Every write verifies the viewer authored the prompt**, via Antiphony's own
 * `viewer.isAuthor` on the post. Without that, an owner could point their
 * extension at a stranger's prompt and quietly funnel their callers' voicemail
 * into someone else's inbox.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

/** Antiphony post id of a prompt this viewer authored. */
const promptIdSchema = z.string().min(1).max(128).openapi({
    description: 'Antiphony post id of a prompt the viewer authored',
});

const extensionSchema = z
    .string()
    .regex(EXTENSION_PATTERN, 'extension must be 1–6 digits')
    .nullable()
    .openapi({
        description: 'Keypad code, 1–6 digits. null clears the prompt\'s extension.',
        example: '101',
    });

const RoutingSchema = z.object({
    defaultPromptId: z.string().nullable().openapi({
        description: 'Where an un-targeted voicemail lands. null = newest-prompt fallback.',
    }),
    extensions: z.record(z.string(), z.string()).openapi({
        description: 'Keypad code → prompt id',
    }),
});

/**
 * The shared ownership guard (`checkPromptOwnership`), phrased for this route:
 * routing is what the caller was trying to do, so that's what the message says.
 */
async function assertOwnedPrompt(
    c: Context,
    promptId: string,
    uid: string,
): Promise<{ ok: true } | { ok: false; status: 400 | 403 | 404; message: string }> {
    const owned = await checkPromptOwnership(c, promptId, uid);
    if (owned.ok) return { ok: true };

    const message = {
        not_found: 'Prompt not found',
        not_author: 'You can only route voicemail to your own prompts',
        not_a_prompt: 'Voicemail can only be routed to a prompt, not a reply',
    }[owned.reason];
    return { ok: false, status: owned.status, message };
}

const getRoutingRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Voicemail'],
    operationId: 'getVoicemailRouting',
    summary: "Get the viewer's voicemail routing",
    description:
        'The default prompt an un-targeted voicemail lands on, plus the keypad-extension map. This ' +
        'is the owner-facing view of what an inbound channel reads from the system voicemail route.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(RoutingSchema, 'The current routing config'),
    },
});

app.openapi(getRoutingRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const routing = await getVoicemailRouting(uid);
    return c.json(
        {
            success: true as const,
            data: { defaultPromptId: routing.defaultPromptId ?? null, extensions: routing.extensions },
        },
        200,
    );
});

const setDefaultRoute = createAppRoute({
    method: 'put',
    path: '/default',
    tags: ['Voicemail'],
    operationId: 'setDefaultVoicemailPrompt',
    summary: 'Set the default voicemail prompt',
    description:
        'Chooses where a voicemail with no keypad extension lands. Passing null reverts to the ' +
        "newest-prompt fallback. The prompt must be one the viewer authored.",
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: {
            content: { 'application/json': { schema: z.object({ promptId: promptIdSchema.nullable() }) } },
            description: 'The prompt to default to, or null to clear',
        },
    },
    responses: {
        200: jsonResponse(
            z.object({ defaultPromptId: z.string().nullable() }),
            'The new default',
        ),
        400: errorResponse('Malformed body, or the id names a reply rather than a prompt'),
        403: errorResponse('The prompt belongs to someone else'),
        404: errorResponse('No such prompt'),
    },
});

app.openapi(setDefaultRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { promptId } = c.req.valid('json');

    if (promptId) {
        const owned = await assertOwnedPrompt(c, promptId, uid);
        if (!owned.ok) return c.json(errorEnvelope(c, owned.message), owned.status);
    }

    await setDefaultPrompt(uid, promptId);
    return c.json({ success: true as const, data: { defaultPromptId: promptId } }, 200);
});

const setExtensionRoute = createAppRoute({
    method: 'put',
    path: '/extension',
    tags: ['Voicemail'],
    operationId: 'setPromptExtension',
    summary: "Set or clear a prompt's keypad extension",
    description:
        'Gives one of the viewer\'s prompts a keypad code a caller can dial to reach it directly, or ' +
        'clears it with null. Codes are unique per owner — reusing one that is already assigned is a ' +
        'conflict rather than a silent reassignment.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: {
            content: {
                'application/json': {
                    schema: z.object({ promptId: promptIdSchema, extension: extensionSchema }),
                },
            },
            description: 'The prompt and the extension to give it',
        },
    },
    responses: {
        200: jsonResponse(
            z.object({ promptId: z.string(), extension: z.string().nullable() }),
            'The updated mapping',
        ),
        400: errorResponse('Malformed body, a non-prompt id, or too many extensions'),
        403: errorResponse('The prompt belongs to someone else'),
        404: errorResponse('No such prompt'),
        409: errorResponse('That extension is already assigned to another prompt'),
    },
});

app.openapi(setExtensionRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { promptId, extension } = c.req.valid('json');

    const owned = await assertOwnedPrompt(c, promptId, uid);
    if (!owned.ok) return c.json(errorEnvelope(c, owned.message), owned.status);

    try {
        await setPromptExtension(uid, promptId, extension);
    } catch (err) {
        if (err instanceof ExtensionTakenError) {
            return c.json(errorEnvelope(c, err.message), 409);
        }
        if (err instanceof TooManyExtensionsError) {
            return c.json(errorEnvelope(c, err.message), 400);
        }
        throw err;
    }

    return c.json({ success: true as const, data: { promptId, extension } }, 200);
});

export { app as voicemailConfigRoute };
