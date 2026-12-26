import { OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
    PRIVATE_PROMPTS_PER_DAY,
    PrivatePromptReceivedViewSchema,
    PrivatePromptSenderSchema,
    PrivatePromptSentViewSchema,
} from 'shared/types/private-prompts';
import { REPORT_DETAILS_MAX_LENGTH, ReportReasonSchema } from 'shared/types/reports';
import { checkRateLimit, rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import {
    checkIdempotency,
    failIdempotency,
    IdempotencyInProgressError,
    saveIdempotencyResult,
} from '../../../lib/idempotency.js';
import { logger } from '../../../lib/logger.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { envelopeValidationHook, errorResponse, jsonResponse } from '../../../lib/openapi-envelopes.js';
import { findPromptByLink, findReceivedPrompt, findSentPrompt } from '../../../lib/private-prompt-access.js';
import {
    composeReceivedPrompt,
    composeSentPrompts,
    createPrivatePrompt,
    deletePrivatePrompt,
    notifyPrivateReply,
    replyToPrivatePrompt,
    resolvePrivatePromptRecipient,
    senderOf,
} from '../../../lib/private-prompts.js';
import {
    blockPrivatePromptSender,
    createContentReport,
    getLinkedDid,
    listPrivatePromptsByAuthor,
    loadUserProfile,
    markPrivatePromptOpened,
    markPrivatePromptPlayed,
    type PrivatePrompt,
    type PrivatePromptCursor,
} from '../../../lib/ports/bindings.js';
import { alertOperatorsOfReport } from '../../../lib/report-alerts.js';
import { readUploadForm } from '../../../lib/upload-form.js';

/**
 * `/api/v1/private-prompts` — a prompt addressed to one AT Protocol account
 * (`docs/decisions/private-prompts.md`).
 *
 * A resource of its own and not a third `visibility` on `/prompts`: every read
 * under `/prompts` treats a private prompt as one that does not exist, so no
 * existing route or client can show one by accident.
 *
 * Two halves. The author's routes take a post id and a full creator session. The
 * recipient's take the token in the link, and either kind of session, because
 * a recipient usually signs in from the page the link opens.
 *
 * Every refusal is {@link notFound}, the same body whatever the reason. Who may
 * see what is decided in `lib/private-prompt-access.ts` and nowhere else.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const notFound = (c: Context) => errorEnvelope(c, 'Not found', { code: 'NOT_FOUND' });
const unavailable = (c: Context) => errorEnvelope(c, 'Could not load this right now. Please try again.');

const TAGS = ['Private prompts'];
const NOT_FOUND = errorResponse('No such private prompt, or it is not yours to see. The two look the same.');
const UPSTREAM = errorResponse('The audio service did not answer; try again');

const author = requireAuth();
const recipient = requireAuth({ audiences: ['creator', 'responder'] });

const IdParams = z.object({ id: z.string().min(1).max(128).openapi({ description: "The prompt's id" }) });
const TokenParams = z.object({
    token: z.string().min(1).max(128).openapi({ description: 'The last part of the link the author shared' }),
});

// ---------------------------------------------------------------------------
// The multipart body: a recording, plus fields
// ---------------------------------------------------------------------------

/** Documentation only, as `audio-upload.ts` does it: the handler does the parsing. */
const recordingBody = (properties: Record<string, { type: 'string'; format?: string; description: string }>) => ({
    required: true,
    content: {
        'multipart/form-data': {
            schema: {
                type: 'object' as const,
                required: ['file', ...(properties.recipient ? ['recipient'] : [])],
                properties: {
                    file: {
                        type: 'string' as const,
                        format: 'binary',
                        description: 'The recording, up to 25 MB: webm, ogg, mp4, m4a, mpeg or wav.',
                    },
                    durationMs: { type: 'string' as const, description: 'Its length in milliseconds. Optional.' },
                    ...properties,
                },
            },
        },
    },
});

const DurationField = z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000).optional();
const CreateFields = z.object({
    recipient: z.string().trim().min(1).max(2048),
    text: z.string().trim().max(3000).default(''),
    transcribe: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    durationMs: DurationField,
});
const ReplyFields = z.object({ durationMs: DurationField });

type Received<T> = { ok: true; fields: T; file: File; mimeType: string } | { ok: false; message: string };

/** Read the form, check the recording and validate the fields beside it. */
async function readRecording<S extends z.ZodType>(c: Context, schema: S): Promise<Received<z.infer<S>>> {
    const received = await readUploadForm(c, MAX_AUDIO_SIZE);
    if (!received.ok) {
        return {
            ok: false,
            message: received.reason === 'too-large' ? AUDIO_TOO_LARGE_MESSAGE : 'Expected multipart/form-data',
        };
    }
    const { file, ...rest } = Object.fromEntries(received.form.entries());
    if (!(file instanceof File)) return { ok: false, message: 'Missing "file" field' };
    const audio = validateAudioFile(file);
    if (!audio.ok) return { ok: false, message: audio.message };
    const fields = schema.safeParse(rest);
    if (!fields.success) {
        const issue = fields.error.issues[0];
        return { ok: false, message: `Invalid "${issue?.path.join('.') ?? 'form'}" field` };
    }
    return { ok: true, fields: fields.data, file, mimeType: audio.mimeType };
}

// ---------------------------------------------------------------------------
// POST / — send one
// ---------------------------------------------------------------------------

const CreatedSchema = z.object({ id: z.string(), link: z.string() });

const createPrivatePromptRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: TAGS,
    operationId: 'createPrivatePrompt',
    summary: 'Record a prompt for one person',
    description:
        'Creates a prompt that only the author and one AT Protocol account can play or answer, and returns ' +
        'the link to send them. The recipient does not need a Vox Pop account. Vox Pop does not contact them.\n\n' +
        'The recording goes straight into private storage; if that cannot be set up, nothing is created. ' +
        `Deleted after 30 days if never opened. Up to ${PRIVATE_PROMPTS_PER_DAY} a day.\n\n` +
        'Send an `Idempotency-Key` so a retry cannot make a second prompt.',
    middleware: [author, rateLimit(RATE_LIMITS.hourly)] as const,
    request: {
        body: recordingBody({
            recipient: { type: 'string', description: 'Who it is for: an AT Protocol handle or DID.' },
            text: { type: 'string', description: 'What it is about, up to 3000 characters. Optional.' },
            transcribe: {
                type: 'string',
                description: '`false` to keep both the prompt and the reply from being transcribed. Defaults to `true`.',
            },
        }),
    },
    responses: {
        200: jsonResponse(CreatedSchema, 'The prompt, and the link to share'),
        400: errorResponse('Bad recording or field, no account with that handle, or addressed to yourself'),
        409: errorResponse('The same request is still running, or this audio file has been used before'),
        429: errorResponse(`Too many requests, or more than ${PRIVATE_PROMPTS_PER_DAY} private prompts in a day`),
        502: UPSTREAM,
    },
});

app.openapi(createPrivatePromptRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    try {
        const replay = await checkIdempotency(c, uid);
        if (replay) {
            const data = CreatedSchema.parse(replay.cached);
            return c.json({ success: true as const, data }, 200);
        }
    } catch (err) {
        if (err instanceof IdempotencyInProgressError) {
            return c.json(errorEnvelope(c, err.message, { code: 'conflict' }), 409);
        }
        throw err;
    }

    // Everything past here either saves the result or lets go of the key.
    let saved = false;
    try {
        const form = await readRecording(c, CreateFields);
        if (!form.ok) return c.json(errorEnvelope(c, form.message), 400);
        const { text, transcribe, durationMs } = form.fields;

        const to = await resolvePrivatePromptRecipient(form.fields.recipient);
        if (!to) {
            return c.json(errorEnvelope(c, 'No account with that handle', { code: 'RECIPIENT_NOT_FOUND' }), 400);
        }
        if (to.did === (await getLinkedDid(uid))) {
            return c.json(errorEnvelope(c, 'You cannot send a private prompt to yourself'), 400);
        }

        const quota = await checkRateLimit(
            `ratelimit_private-prompt_${uid}`,
            { limit: PRIVATE_PROMPTS_PER_DAY, windowMs: 24 * 60 * 60 * 1000 },
            c.get('requestId'),
        );
        if (!quota.allowed) {
            return c.json(
                errorEnvelope(c, `You can send ${PRIVATE_PROMPTS_PER_DAY} private prompts a day`, { code: 'rate_limited' }),
                429,
            );
        }

        const created = await createPrivatePrompt(c, {
            authorUid: uid,
            recipient: to,
            text,
            transcribe,
            recording: { file: form.file, mimeType: form.mimeType, durationMs },
            idempotencyKey: c.req.header('idempotency-key')?.trim() || undefined,
        });
        if (!created.ok) {
            const status = created.status === 404 ? 502 : created.status;
            return c.json(errorEnvelope(c, created.message, { code: created.code }), status);
        }
        const data = { id: created.id, link: created.link };
        // The prompt exists now, so the key is never let go again: a retry after
        // a failed save has to wait rather than send a second one.
        saved = true;
        await saveIdempotencyResult(c, uid, data);
        return c.json({ success: true as const, data }, 200);
    } finally {
        if (!saved) await failIdempotency(c, uid);
    }
});

// ---------------------------------------------------------------------------
// The author's own: list, read, take back
// ---------------------------------------------------------------------------

/** `{ISO date}_{post id}`: where the next page starts. */
function parseCursor(raw: string): PrivatePromptCursor | null {
    const at = raw.indexOf('_');
    const createdAt = new Date(raw.slice(0, at));
    const postId = raw.slice(at + 1);
    return at > 0 && postId && !Number.isNaN(createdAt.getTime()) ? { createdAt, postId } : null;
}
const cursorAfter = (prompt: PrivatePrompt) => `${prompt.createdAt.toISOString()}_${prompt.postId}`;

const listRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: TAGS,
    operationId: 'listPrivatePrompts',
    summary: 'List the private prompts the viewer sent',
    description: 'Newest first, each with whether it was opened, played and answered, and the reply if there is one.',
    middleware: [author, rateLimit(RATE_LIMITS.read)] as const,
    request: {
        query: z.object({
            cursor: z.string().max(512).optional(),
            limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
    },
    responses: {
        200: jsonResponse(
            z.object({ items: z.array(PrivatePromptSentViewSchema), nextCursor: z.string().nullable() }),
            "The viewer's private prompts",
        ),
        400: errorResponse('Validation failed'),
        502: UPSTREAM,
    },
});

app.openapi(listRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { cursor, limit } = c.req.valid('query');
    const after = cursor ? parseCursor(cursor) : undefined;
    if (after === null) return c.json(errorEnvelope(c, 'Invalid cursor'), 400);

    const rows = await listPrivatePromptsByAuthor(uid, limit + 1, after);
    const page = rows.slice(0, limit);
    const items = await composeSentPrompts(c, uid, page);
    if (!items) return c.json(unavailable(c), 502);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? cursorAfter(last) : null;
    return c.json({ success: true as const, data: { items, nextCursor } }, 200);
});

const getRoute = createAppRoute({
    method: 'get',
    path: '/{id}',
    tags: TAGS,
    operationId: 'getPrivatePrompt',
    summary: 'Read a private prompt the viewer sent',
    middleware: [author, rateLimit(RATE_LIMITS.read)] as const,
    request: { params: IdParams },
    responses: {
        200: jsonResponse(PrivatePromptSentViewSchema, 'The prompt, its status, and the reply'),
        404: NOT_FOUND,
        502: UPSTREAM,
    },
});

app.openapi(getRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const prompt = await findSentPrompt(uid, c.req.valid('param').id);
    if (!prompt) return c.json(notFound(c), 404);
    const views = await composeSentPrompts(c, uid, [prompt]);
    if (!views?.[0]) return c.json(unavailable(c), 502);
    return c.json({ success: true as const, data: views[0] }, 200);
});

const deleteRoute = createAppRoute({
    method: 'delete',
    path: '/{id}',
    tags: TAGS,
    operationId: 'deletePrivatePrompt',
    summary: 'Take back a private prompt',
    description: 'Deletes the prompt and any reply to it, for good. The link stops working at once.',
    middleware: [author, rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: IdParams },
    responses: {
        200: jsonResponse(z.object({ deleted: z.literal(true) }), 'It is gone'),
        404: NOT_FOUND,
        502: UPSTREAM,
    },
});

app.openapi(deleteRoute, async (c) => {
    const prompt = await findSentPrompt(c.get('viewerUid')!, c.req.valid('param').id);
    if (!prompt) return c.json(notFound(c), 404);
    const res = await deletePrivatePrompt(c, prompt);
    if (!res.ok) return c.json(errorEnvelope(c, 'It could not be deleted. Please try again.'), 502);
    return c.json({ success: true as const, data: { deleted: true as const } }, 200);
});

// ---------------------------------------------------------------------------
// The recipient's, by link
// ---------------------------------------------------------------------------

const senderRoute = createAppRoute({
    method: 'get',
    path: '/link/{token}',
    tags: TAGS,
    operationId: 'getPrivatePromptSender',
    summary: 'Who a private prompt is from',
    description:
        "The sender's name and nothing else, for the page a recipient sees before signing in. Anyone holding the " +
        'link can read this; the prompt itself needs `GET /private-prompts/link/{token}/prompt`.',
    security: [],
    middleware: [rateLimit(RATE_LIMITS.read)] as const,
    request: { params: TokenParams },
    responses: {
        200: jsonResponse(z.object({ sender: PrivatePromptSenderSchema }), "The sender's name"),
        404: NOT_FOUND,
    },
});

app.openapi(senderRoute, async (c) => {
    const found = await findPromptByLink(c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    return c.json({ success: true as const, data: { sender: senderOf(found.author) } }, 200);
});

const openRoute = createAppRoute({
    method: 'get',
    path: '/link/{token}/prompt',
    tags: TAGS,
    operationId: 'openPrivatePrompt',
    summary: 'Open a private prompt sent to the viewer',
    description:
        'The prompt, and the reply if the viewer has sent one. Only for the account it was sent to. The first call ' +
        'marks it opened, which the author sees.',
    middleware: [recipient, rateLimit(RATE_LIMITS.read)] as const,
    request: { params: TokenParams },
    responses: {
        200: jsonResponse(PrivatePromptReceivedViewSchema, 'The prompt'),
        404: NOT_FOUND,
        502: UPSTREAM,
    },
});

app.openapi(openRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const found = await findReceivedPrompt(uid, c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    const view = await composeReceivedPrompt(c, uid, found);
    if (!view) return c.json(unavailable(c), 502);
    if (!(await markPrivatePromptOpened(found.prompt.postId))) return c.json(notFound(c), 404);
    return c.json({ success: true as const, data: view }, 200);
});

const DoneSchema = z.object({ done: z.literal(true) });

const playedRoute = createAppRoute({
    method: 'post',
    path: '/link/{token}/played',
    tags: TAGS,
    operationId: 'markPrivatePromptPlayed',
    summary: 'Say the viewer played a private prompt',
    description: 'Sent when playback starts. The author sees that it was played, and when.',
    middleware: [recipient, rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: TokenParams },
    responses: { 200: jsonResponse(DoneSchema, 'Recorded'), 404: NOT_FOUND },
});

app.openapi(playedRoute, async (c) => {
    const found = await findReceivedPrompt(c.get('viewerUid')!, c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    await markPrivatePromptPlayed(found.prompt.postId);
    return c.json({ success: true as const, data: { done: true as const } }, 200);
});

const replyRoute = createAppRoute({
    method: 'post',
    path: '/link/{token}/reply',
    tags: TAGS,
    operationId: 'replyToPrivatePrompt',
    summary: 'Reply to a private prompt',
    description:
        'One reply, heard only by the author. To record it again, delete it first with `DELETE /replies/{replyId}`.',
    middleware: [recipient, rateLimit(RATE_LIMITS.hourly)] as const,
    request: { params: TokenParams, body: recordingBody({}) },
    responses: {
        200: jsonResponse(z.object({ id: z.string() }), 'The reply'),
        400: errorResponse('Bad recording or field'),
        404: NOT_FOUND,
        409: errorResponse('Already answered, or this audio file has been used before'),
        502: UPSTREAM,
    },
});

app.openapi(replyRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    // Before the body: a refused caller should not get to upload 25 MB first.
    const found = await findReceivedPrompt(uid, c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    const form = await readRecording(c, ReplyFields);
    if (!form.ok) return c.json(errorEnvelope(c, form.message), 400);

    const { prompt } = found;
    const replied = await replyToPrivatePrompt(c, {
        prompt,
        uid,
        recording: { file: form.file, mimeType: form.mimeType, durationMs: form.fields.durationMs },
    });
    if (!replied.ok) return c.json(errorEnvelope(c, replied.message, { code: replied.code }), replied.status);

    runAfterResponse(c, loadUserProfile(uid).then((replier) => notifyPrivateReply(prompt, replier)));
    return c.json({ success: true as const, data: { id: replied.id } }, 200);
});

const blockRoute = createAppRoute({
    method: 'post',
    path: '/link/{token}/block',
    tags: TAGS,
    operationId: 'blockPrivatePromptSender',
    summary: 'Block the sender of a private prompt',
    description:
        'None of their private prompts will open for the viewer again, this one included. The sender is not told: ' +
        'to them, a prompt that is blocked looks like one that was never opened.',
    middleware: [recipient, rateLimit(RATE_LIMITS.burst)] as const,
    request: { params: TokenParams },
    responses: { 200: jsonResponse(DoneSchema, 'Blocked'), 404: NOT_FOUND },
});

app.openapi(blockRoute, async (c) => {
    const found = await findReceivedPrompt(c.get('viewerUid')!, c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    await blockPrivatePromptSender(found.prompt.recipientDid, found.prompt.authorUid);
    return c.json({ success: true as const, data: { done: true as const } }, 200);
});

const reportRoute = createAppRoute({
    method: 'post',
    path: '/link/{token}/report',
    tags: TAGS,
    operationId: 'reportPrivatePrompt',
    summary: 'Report a private prompt',
    description:
        'Tells the Vox Pop operators, in the same queue as public reports. They see who sent it and the reason ' +
        'given, and cannot play it.',
    middleware: [recipient, rateLimit(RATE_LIMITS.hourly)] as const,
    request: {
        params: TokenParams,
        body: {
            content: {
                'application/json': {
                    schema: z.strictObject({
                        reason: ReportReasonSchema,
                        details: z.string().trim().max(REPORT_DETAILS_MAX_LENGTH).optional(),
                    }),
                },
            },
        },
    },
    responses: { 200: jsonResponse(DoneSchema, 'The report was received'), 400: errorResponse('Validation failed'), 404: NOT_FOUND },
});

app.openapi(reportRoute, async (c) => {
    const found = await findReceivedPrompt(c.get('viewerUid')!, c.req.valid('param').token);
    if (!found) return c.json(notFound(c), 404);
    const { reason, details } = c.req.valid('json');
    const { postId, authorUid } = found.prompt;
    const outcome = await createContentReport({
        subjectType: 'prompt',
        subjectId: postId,
        reason,
        ...(details ? { details } : {}),
    });
    // The author is logged because taking the prompt back deletes the row that names them.
    logger.info({ subjectId: postId, authorUid, reason, outcome }, '[private-prompts] report received');
    if (outcome === 'opened') runAfterResponse(c, alertOperatorsOfReport({ subjectId: postId, reason }));
    return c.json({ success: true as const, data: { done: true as const } }, 200);
});

export { app as privatePromptsRoute };
