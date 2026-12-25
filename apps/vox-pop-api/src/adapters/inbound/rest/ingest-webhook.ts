import { OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import {
    getAccountBlock,
    getVoicemailRouting,
    verifyInboundWebhook,
} from '../../../lib/ports/bindings.js';
import { listAntiphonyPosts, uploadBlobToAntiphony } from '../../../lib/antiphony-client.js';
import { postIdFromUri } from '../../../lib/antiphony-post-view.js';
import { checkPromptOwnership } from '../../../lib/prompt-ownership.js';
import { resolveReplyUploadTarget } from '../../../lib/reply-space.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { readUploadForm } from '../../../lib/upload-form.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope, narrowUpstreamStatus } from '../../../lib/error-envelope.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';

/**
 * `POST /api/v1/ingest/{id}` — provider-agnostic inbound audio webhook.
 *
 * Lets any external phone provider (Telnyx, Asterisk, FreeSWITCH, Vonage,
 * user-owned Twilio, Zapier, or custom script) push an audio recording directly
 * into a creator's Vox Pop inbox without going through Vox Pop's Twilio
 * infrastructure.
 *
 * ## Authentication & Attribution
 *
 * Authenticated by the per-webhook 256-bit bearer token (`vpwh_…`) in either:
 *   - `Authorization: Bearer <token>`
 *   - `X-VoxPop-Webhook-Token: <token>`
 *
 * Replies are always attributed to `ANONYMOUS_REPLIER_UID` rather than resolving
 * caller-supplied phone numbers, so a leaked webhook token can never impersonate
 * another Vox Pop user or mint shadow `users` rows.
 *
 * ## Why bytes-in (multipart/form-data) instead of fetching a URL
 *
 * Same boundary as `system-audio-upload.ts`: accepting raw audio bytes keeps
 * arbitrary URL fetching (SSRF) and third-party provider credentials out of the
 * BFF, and works uniformly for every phone provider and local script.
 */

const PromptIdSchema = z.string().trim().min(1).max(128).regex(/^[^/]+$/);

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

function extractWebhookToken(c: Context): string | null {
    const auth = c.req.header('authorization');
    if (auth?.startsWith('Bearer ')) {
        const token = auth.slice('Bearer '.length).trim();
        if (token.length > 0) return token;
    }
    const header = c.req.header('x-voxpop-webhook-token')?.trim();
    return header && header.length > 0 ? header : null;
}

async function resolveTargetPromptId(
    c: Context,
    ownerUid: string,
    explicitPromptId: string | null,
    webhookPromptId: string | null,
): Promise<{ ok: true; promptId: string } | { ok: false; status: 404 | 422; message: string; code: string }> {
    const pinned = explicitPromptId ?? webhookPromptId;
    if (pinned) {
        const owned = await checkPromptOwnership(c, pinned, ownerUid);
        if (!owned.ok) {
            return {
                ok: false,
                status: 404,
                message: 'Target prompt not found',
                code: 'not_found',
            };
        }
        return { ok: true, promptId: postIdFromUri(owned.post.uri) };
    }

    // No prompt pinned on the request or webhook: follow the owner's voicemail
    // default prompt, falling back to their newest live prompt.
    const routing = await getVoicemailRouting(ownerUid);
    if (routing.defaultPromptId) {
        const owned = await checkPromptOwnership(c, routing.defaultPromptId, ownerUid);
        if (owned.ok) return { ok: true, promptId: postIdFromUri(owned.post.uri) };
    }

    const newest = await listAntiphonyPosts(
        c,
        { kind: 'prompt', limit: 1 },
        { actingActor: ownerUid },
    );
    const first = newest.ok ? newest.data?.items?.[0] : undefined;
    if (first && first.viewer?.isAuthor === true) {
        return { ok: true, promptId: postIdFromUri(first.uri) };
    }

    return {
        ok: false,
        status: 422,
        message: 'No live prompt available to receive this recording. Create a prompt first or specify promptId.',
        code: 'unprocessable_entity',
    };
}

const IngestResultSchema = z
    .object({
        replyId: z.string(),
        promptId: z.string(),
    })
    .openapi('InboundWebhookIngestResult');

/**
 * The multipart body, for the DOCUMENT only. A plain JSON Schema object rather
 * than a Zod schema on purpose: `@hono/zod-openapi` attaches a form validator
 * only when the body schema is a `ZodType`, so this documents the fields
 * without putting a validator in front of the handler's own parsing and its
 * specific size/MIME error messages. Runtime behaviour is unchanged.
 */
const INGEST_WEBHOOK_BODY = {
    type: 'object' as const,
    required: ['file'],
    properties: {
        file: {
            type: 'string' as const,
            format: 'binary',
            description:
                'Audio recording up to 25 MB: audio/webm, audio/ogg, audio/mp4, audio/m4a, audio/mpeg, or audio/wav.',
        },
        promptId: {
            type: 'string' as const,
            description: 'Optional prompt id to target, overriding the webhook default.',
        },
        text: {
            type: 'string' as const,
            maxLength: 3000,
            description: 'Optional note or transcript accompanying the recording (up to 3000 characters).',
        },
        durationSec: {
            type: 'number' as const,
            minimum: 0,
            description: 'Optional recording duration in seconds.',
        },
    },
};

const ingestRoute = createAppRoute({
    method: 'post',
    path: '/{id}',
    tags: ['Inbound webhooks'],
    operationId: 'ingestInboundWebhookAudio',
    summary: 'Push an audio recording into a creator inbox via inbound webhook',
    description:
        'Accepts `multipart/form-data` with a `file` audio recording and optional `promptId`, `text`, and `durationSec`. ' +
        'Authenticate with `Authorization: Bearer <token>` or `X-VoxPop-Webhook-Token: <token>`.',
    'x-voxpop-public-description':
        'Push an audio recording directly into a creator inbox in a single HTTP request.\n\n' +
        'Send `multipart/form-data` containing a `file` field (audio up to 25 MB: m4a, mp4, mpeg, webm, ogg, or wav) ' +
        'and optional fields: `promptId` (overrides the webhook default), `text` (optional note or transcript, up to ' +
        '3000 chars), and `durationSec`.\n\n' +
        'Authenticate with the per-webhook bearer token (`vpwh_…`) in `Authorization: Bearer <token>` or ' +
        '`X-VoxPop-Webhook-Token: <token>`. Supports `Idempotency-Key`.',
    'x-voxpop-error-codes': [
        'validation_failed',
        'unauthenticated',
        'account_disabled',
        'account_deactivated',
        'not_found',
        'conflict',
        'unprocessable_entity',
        'service_unavailable',
    ],
    middleware: [rateLimit(RATE_LIMITS.hourly)] as const,
    security: [],
    'x-voxpop-public': true,
    request: {
        params: z.object({ id: z.string().min(1).max(64) }),
        headers: z.object({
            'X-VoxPop-Webhook-Token': z
                .string()
                .optional()
                .openapi({
                    description:
                        'Per-webhook bearer token (`vpwh_…`). Alternative to sending `Authorization: Bearer <token>`.',
                }),
            'Idempotency-Key': z
                .string()
                .optional()
                .openapi({
                    description: 'Optional caller-supplied key to safely retry the upload without creating duplicate replies.',
                }),
        }),
        body: {
            required: true,
            content: { 'multipart/form-data': { schema: INGEST_WEBHOOK_BODY } },
        },
    },
    responses: {
        201: jsonResponse(IngestResultSchema, 'Audio uploaded and reply created', {
            example: {
                success: true,
                data: {
                    replyId: '3l6zq2mxk4s2a',
                    promptId: '3l6yhw7b2fk2c',
                },
            },
        }),
        400: errorResponse('Invalid multipart payload or audio file'),
        401: errorResponse('Missing or invalid webhook token'),
        403: errorResponse('Owner account disabled or deactivated'),
        404: errorResponse('Target prompt not found'),
        409: errorResponse('Idempotent request already in progress'),
        422: errorResponse('Owner has no live prompt to receive this recording'),
        502: errorResponse('Audio service unavailable'),
    },
});

app.openapi(ingestRoute, async (c) => {
    const { id } = c.req.valid('param');
    const token = extractWebhookToken(c);
    if (!token) {
        return c.json(errorEnvelope(c, 'Missing webhook token', { code: 'unauthenticated' }), 401);
    }

    const webhook = await verifyInboundWebhook(id, token);
    if (!webhook) {
        return c.json(errorEnvelope(c, 'Invalid or revoked webhook token', { code: 'unauthenticated' }), 401);
    }

    const block = await getAccountBlock(webhook.uid);
    if (block) {
        return c.json(
            errorEnvelope(
                c,
                block === 'deactivated'
                    ? 'This account was deactivated.'
                    : 'This account has been disabled.',
                { code: block === 'deactivated' ? 'account_deactivated' : 'account_disabled' },
            ),
            403,
        );
    }

    const received = await readUploadForm(c, MAX_AUDIO_SIZE);
    if (!received.ok) {
        if (received.reason === 'too-large') {
            return c.json(errorEnvelope(c, AUDIO_TOO_LARGE_MESSAGE, { code: 'validation_failed' }), 400);
        }
        return c.json(errorEnvelope(c, 'Expected multipart/form-data', { code: 'validation_failed' }), 400);
    }
    const formData = received.form;

    const file = formData.get('file');
    if (!file || !(file instanceof File)) {
        return c.json(errorEnvelope(c, 'Missing "file" field', { code: 'validation_failed' }), 400);
    }

    const validAudio = validateAudioFile(file);
    if (!validAudio.ok) {
        return c.json(errorEnvelope(c, validAudio.message, { code: 'validation_failed' }), 400);
    }

    const rawPromptId = formData.get('promptId');
    let explicitPromptId: string | null = null;
    if (typeof rawPromptId === 'string' && rawPromptId.trim().length > 0) {
        const parsedPromptId = PromptIdSchema.safeParse(rawPromptId);
        if (!parsedPromptId.success) {
            return c.json(errorEnvelope(c, 'Invalid "promptId" field', { code: 'validation_failed' }), 400);
        }
        explicitPromptId = parsedPromptId.data;
    }

    const rawText = formData.get('text');
    let text = '';
    if (typeof rawText === 'string') {
        if (rawText.length > 3000) {
            return c.json(errorEnvelope(c, '"text" must be 3000 characters or fewer', { code: 'validation_failed' }), 400);
        }
        text = rawText;
    }

    const rawDuration = formData.get('durationSec');
    let duration: number | undefined;
    if (typeof rawDuration === 'string' && rawDuration.trim().length > 0) {
        const n = Number(rawDuration);
        if (!Number.isFinite(n) || n <= 0) {
            return c.json(errorEnvelope(c, 'Invalid "durationSec" field', { code: 'validation_failed' }), 400);
        }
        duration = Math.round(n);
    }

    const authorUid = ANONYMOUS_REPLIER_UID;

    // Idempotency namespaced to the webhook owner + id.
    const idemScope = `webhook:${webhook.id}`;
    try {
        const idem = await checkIdempotency(c, idemScope);
        if (idem) {
            return c.json(idem.cached as { success: true; data: z.infer<typeof IngestResultSchema> }, 201);
        }
    } catch (err) {
        if (err instanceof IdempotencyInProgressError) {
            return c.json(errorEnvelope(c, err.message, { code: 'conflict' }), 409);
        }
        throw err;
    }

    let target: Awaited<ReturnType<typeof resolveTargetPromptId>>;
    let created: Awaited<ReturnType<typeof createReplyOrchestrated>>;
    try {
        target = await resolveTargetPromptId(c, webhook.uid, explicitPromptId, webhook.promptId);
        if (!target.ok) {
            await failIdempotency(c, idemScope);
            return c.json(errorEnvelope(c, target.message, { code: target.code }), target.status);
        }

        const uploadTarget = await resolveReplyUploadTarget(c, target.promptId, authorUid);
        if (!uploadTarget) {
            await failIdempotency(c, idemScope);
            return c.json(errorEnvelope(c, 'Reply space unavailable', { code: 'service_unavailable' }), 502);
        }

        const upload = await uploadBlobToAntiphony(c, {
            file,
            filename: file.name || 'recording',
            actingActor: authorUid,
            contentType: validAudio.mimeType,
            ...(uploadTarget.kind === 'hosted' ? { space: uploadTarget.space } : { remoteSpace: uploadTarget.remoteSpace }),
        });
        if (!upload.ok || !upload.data) {
            await failIdempotency(c, idemScope);
            return c.json(
                upload.errorBody ?? errorEnvelope(c, 'Audio upload failed', { code: 'service_unavailable' }),
                narrowUpstreamStatus(upload.status, [400, 401, 502] as const),
            );
        }

        created = await createReplyOrchestrated(c, {
            authorUid,
            parentPostId: target.promptId,
            text,
            embed: {
                $type: 'dev.antiphony.embed.audio',
                audio: upload.data.blob,
                ...(duration !== undefined ? { duration } : {}),
            },
            idempotencyKey: c.req.header('idempotency-key'),
        });
    } catch (err) {
        await failIdempotency(c, idemScope);
        throw err;
    }

    if (!created.ok || !created.data) {
        await failIdempotency(c, idemScope);
        return c.json(
            created.errorBody ?? errorEnvelope(c, 'Failed to create reply', { code: 'service_unavailable' }),
            narrowUpstreamStatus(created.status, [400, 401, 403, 404, 409, 502] as const),
        );
    }

    const replyId = created.data.postId;
    const responseBody = {
        success: true as const,
        data: { replyId, promptId: target.promptId },
    };
    await saveIdempotencyResult(c, idemScope, responseBody);
    return c.json(responseBody, 201);
});

export { app as ingestWebhookRoute };
