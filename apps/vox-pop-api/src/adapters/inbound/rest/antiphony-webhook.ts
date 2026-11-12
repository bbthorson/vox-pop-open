import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
    WEBHOOK_EVENT_ID_HEADER,
    WEBHOOK_EVENT_TYPES,
    WEBHOOK_SIGNATURE_HEADER,
    WebhookEventSchema,
    verifyWebhookSignature,
    type PostDeletedWebhook,
    type StageSettledWebhook,
    type WebhookEvent,
} from 'shared/types/webhooks';
import { runAfterResponse } from '../../../lib/after-response.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { deletePostAppState, replyAppEnrichmentService } from '../../../lib/ports/bindings.js';
import { runReplyEnrichment } from '../../../lib/reply-enrichment.js';

/**
 * `POST /api/v1/webhooks/antiphony` — the receiver for Antiphony's signed
 * webhooks (`specs/enrichment-webhooks.md` in `bbthorson/antiphony`; the
 * payload schemas are re-exported in `packages/shared/types/webhooks.ts`).
 *
 * ## What a webhook is here: an accelerator, never the truth
 *
 * Delivery is at most 3 attempts, unordered, with no redelivery, and a stage
 * can legitimately settle twice (a recompute goes `ready → pending → ready`).
 * So nothing here stores an event, trusts its `status`, or skips one as "seen
 * before". Every event that leads to work just causes a re-read of the post
 * from Antiphony, through the same function the create seam and the sweep
 * already call. A lost event costs latency (the sweep in
 * `lib/enrichment-sweep.ts` still catches it); a duplicate costs one upstream
 * read; an out-of-order one reads the same current state as the rest. That
 * gives latest-wins without a dedupe table.
 *
 * ## Authentication: the HMAC alone
 *
 * No `requireAuth`, no system-auth token: Antiphony holds neither. The body is
 * signed with `ANTIPHONY_WEBHOOK_SECRET` (`X-Antiphony-Signature: sha256=…`
 * over the raw bytes), and that is the whole check. The timestamp and event-id
 * headers are NOT signed, so neither decides anything: staleness is judged
 * from `occurredAt` inside the signed body, and the event id is only logged.
 *
 * ## Order of checks, and why each answers what it does
 *
 * 1. Secret unset or short → 503, nothing read. Fail closed: a receiver with
 *    no secret must not accept anything, and 503 is retried, so a deploy that
 *    forgot the secret loses latency rather than events it could have checked.
 * 2. Raw body read once as bytes, then the signature checked → 401. Parsing
 *    first would change the bytes (key order, whitespace) and nothing in an
 *    unverified body is trustworthy anyway.
 * 3. JSON → 400 if unparseable. An unknown `type` → 2xx and ignored: new event
 *    types are additive, and a 4xx would be logged upstream as a rejection, a
 *    5xx retried, for an event this build will never handle. A known type
 *    that fails its schema → 400.
 * 4. `occurredAt` older than 10 minutes or more than 2 minutes ahead → 400.
 *    Retries span seconds, so this only refuses a replayed capture; 400 is not
 *    retried.
 * 5. Acknowledge, then work. Antiphony waits 3 seconds per attempt inside its
 *    own processing pass, so every slow step (the Antiphony re-read, scoring,
 *    the Postgres deletes) runs after the response via `runAfterResponse`.
 *    Failures there are logged, never thrown: the response has already gone.
 *
 * ## No per-IP rate limit, deliberately
 *
 * Every request comes from Antiphony, so a per-IP bucket would be one bucket
 * for the whole platform, and a 429 makes the sender retry. The body cap below
 * bounds what an unauthenticated caller can make this read before the HMAC
 * rejects it.
 *
 * A plain Hono router like the `/system/*` callbacks, not an OpenAPI route: it
 * is a service-to-service endpoint with no client, written up in
 * `docs/system-api.md`, and declaring a JSON request body would make the
 * framework parse it before the signature is checked.
 */

/** Below 32 characters the secret is treated as unset. */
const MIN_SECRET_LENGTH = 32;

/** Antiphony's bodies are a few hundred bytes; anything near this is not one. */
export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;

/** How old a signed event may be. Antiphony's retries span seconds. */
export const MAX_EVENT_AGE_MS = 10 * 60 * 1000;

/** How far ahead of this clock an event may claim to be (clock skew). */
export const MAX_EVENT_SKEW_MS = 2 * 60 * 1000;

/**
 * The processing stages whose settling can change what reply enrichment
 * computes. `runReplyEnrichment` reads `embed.processing.transcribe` and
 * `embed.transcript` and nothing else, so `denoise`, `trim` and `waveform`
 * settling cannot change its outcome. (A byte-mutating stage that makes
 * Antiphony re-transcribe settles `transcribe` again, which arrives as its own
 * event.)
 */
const ENRICHMENT_STAGES: ReadonlySet<StageSettledWebhook['stage']> = new Set(['transcribe']);

function webhookSecret(): string | undefined {
    const secret = process.env.ANTIPHONY_WEBHOOK_SECRET;
    return secret && secret.length >= MIN_SECRET_LENGTH ? secret : undefined;
}

const KNOWN_TYPES: ReadonlySet<string> = new Set(WEBHOOK_EVENT_TYPES);

/** The `type` of a parsed body, if it has a string one. */
function typeOf(body: unknown): string | undefined {
    if (typeof body !== 'object' || body === null || !('type' in body)) return undefined;
    return typeof body.type === 'string' ? body.type : undefined;
}

const app = new Hono();

app.post(
    '/',
    bodyLimit({
        maxSize: MAX_WEBHOOK_BODY_BYTES,
        onError: (c) => c.json(errorEnvelope(c, 'Webhook body too large', { code: 'payload_too_large' }), 413),
    }),
    async (c) => {
        const requestId = c.get('requestId');
        const eventId = c.req.header(WEBHOOK_EVENT_ID_HEADER);

        // 1. Fail closed before reading anything.
        const secret = webhookSecret();
        if (!secret) {
            logger.error({ requestId }, '[antiphony-webhook] ANTIPHONY_WEBHOOK_SECRET is unset or too short; refusing');
            return c.json(errorEnvelope(c, 'Webhook receiver not configured', { code: 'service_unavailable' }), 503);
        }

        // 2. The exact bytes, once, then the signature over them.
        const rawBody = new Uint8Array(await c.req.arrayBuffer());
        const valid = await verifyWebhookSignature({
            secret,
            rawBody,
            signatureHeader: c.req.header(WEBHOOK_SIGNATURE_HEADER),
        });
        if (!valid) {
            logger.warn({ requestId, eventId }, '[antiphony-webhook] signature check failed');
            return c.json(errorEnvelope(c, 'Invalid webhook signature', { code: 'invalid_signature' }), 401);
        }

        // 3. Only now is the body worth parsing.
        let body: unknown;
        try {
            body = JSON.parse(new TextDecoder().decode(rawBody));
        } catch {
            return c.json(errorEnvelope(c, 'Webhook body must be valid JSON', { code: 'invalid_json' }), 400);
        }

        const type = typeOf(body);
        if (type === undefined || !KNOWN_TYPES.has(type)) {
            // Additive by contract: acknowledge and move on. A body with no
            // `type` at all is treated the same way, since it cannot be told
            // apart from a future shape.
            logger.info({ requestId, eventId, type }, '[antiphony-webhook] unknown event type; ignored');
            return c.json({ success: true as const, data: { received: true, handled: false } }, 200);
        }

        const parsed = WebhookEventSchema.safeParse(body);
        if (!parsed.success) {
            return c.json(
                errorEnvelope(c, 'Webhook body does not match its event type', {
                    code: 'validation_failed',
                    issues: parsed.error.issues,
                }),
                400,
            );
        }
        const event = parsed.data;

        // 4. Staleness from the SIGNED `occurredAt`, never the timestamp header.
        const age = Date.now() - Date.parse(event.occurredAt);
        if (age > MAX_EVENT_AGE_MS) {
            logger.warn({ requestId, eventId, type, occurredAt: event.occurredAt }, '[antiphony-webhook] stale event');
            return c.json(errorEnvelope(c, 'Webhook event is too old', { code: 'webhook_stale' }), 400);
        }
        if (age < -MAX_EVENT_SKEW_MS) {
            logger.warn({ requestId, eventId, type, occurredAt: event.occurredAt }, '[antiphony-webhook] future event');
            return c.json(errorEnvelope(c, 'Webhook event is dated in the future', { code: 'webhook_future' }), 400);
        }

        // 5. Acknowledge now; the work runs after the response.
        runAfterResponse(
            c,
            handleAntiphonyWebhookEvent(event, { requestId, eventId }).catch((err) => {
                logger.error({ err, requestId, eventId, type }, '[antiphony-webhook] event handling failed');
            }),
        );
        return c.json({ success: true as const, data: { received: true, handled: true } }, 202);
    },
);

interface EventLogContext {
    requestId: string | undefined;
    eventId: string | undefined;
}

/**
 * The after-response work for one verified, fresh event. Exported for tests;
 * the route is the only caller.
 */
export async function handleAntiphonyWebhookEvent(event: WebhookEvent, log: EventLogContext): Promise<void> {
    switch (event.type) {
        case 'stage.settled':
            return onStageSettled(event, log);
        case 'post.deleted':
            return onPostDeleted(event, log);
        case 'remote.gone':
        case 'remote.changed':
        case 'remote.recheck_requested':
            // This repo keeps no record of remote posts yet, so there is nothing
            // to update. These get real handlers when org remote posts are built
            // (`specs/organizations.md` § 5, "Remote posts"): `remote.gone` and
            // `remote.changed` will touch whatever app state hangs off a remote
            // post, and `remote.recheck_requested` will answer with
            // `recheckRemoteSpace` over XRPC and a fresh delegation.
            logger.info({ ...log, type: event.type, uri: event.uri }, '[antiphony-webhook] remote event; no remote posts here yet');
            return;
    }
}

/**
 * A processing stage settled. Re-run the reply-enrichment pull for the post,
 * which re-reads the post view and decides from THAT; the event's `status` is
 * logged and never used.
 *
 * ## Why repeating this is safe, and why there is no dedupe table
 *
 * `runReplyEnrichment` is idempotent for a post: it short-circuits on a record
 * already `complete` (no Antiphony read, no model call), and otherwise
 * re-derives its outcome from the live post, so a `pending`, `failed`,
 * `skipped` or gated post is re-read and written back to the same state.
 * The model is only ever called for a record not yet `complete` whose
 * transcript is ready. So a duplicate, reordered or doubled settle each cause
 * one re-read of the truth and converge on the same record. (Concurrent
 * triggers for the same not-yet-scored post can still both score it, as two
 * overlapping sweep passes can; see `runEnrichmentSweep`'s known limitation.)
 *
 * It is called WITHOUT `force`, deliberately: forcing on every settle would
 * re-run a completed model call for each duplicate delivery.
 */
async function onStageSettled(event: StageSettledWebhook, log: EventLogContext): Promise<void> {
    const ctx = { ...log, type: event.type, uri: event.uri, stage: event.stage, status: event.status };

    if (event.postId === undefined) {
        // A remote post. Nothing in this repo records one yet (see above).
        logger.debug(ctx, '[antiphony-webhook] stage settled for a remote post; nothing to do');
        return;
    }
    if (!ENRICHMENT_STAGES.has(event.stage)) {
        logger.debug({ ...ctx, postId: event.postId }, '[antiphony-webhook] stage does not feed enrichment; ignored');
        return;
    }

    // Only a reply this app put into the enrichment pipeline has an `aiStatus`.
    // A prompt has no enrichment row at all, and a reply that was never enqueued
    // must not start spending on the strength of a webhook. Checked here rather
    // than left to `runReplyEnrichment`, which stamps `aiAttemptedAt` before it
    // reads anything and would create a row for a prompt.
    const existing = await replyAppEnrichmentService.get(event.postId);
    if (existing?.aiStatus === undefined) {
        logger.debug({ ...ctx, postId: event.postId }, '[antiphony-webhook] no enrichment record for post; ignored');
        return;
    }

    const outcome = await runReplyEnrichment(event.postId);
    logger.info({ ...ctx, postId: event.postId, outcome: outcome.status }, '[antiphony-webhook] enrichment re-read');
}

/**
 * A hosted post was deleted. Remove this app's state for it with the same
 * idempotent deletes our own delete paths use (`deletePostAppState`, see
 * `adapters/outbound/postgres/erasure-store.ts`): the reply's or prompt's
 * enrichment rows, a prompt's app state, keypad extension, default-prompt
 * pointer and staged uploads. Every statement is a DELETE (or a clear to
 * NULL), so this is a no-op when our own delete already ran, which is the
 * common case: Antiphony sends `post.deleted` for those too.
 *
 * What is deliberately NOT done: `forgetReplyCounters`, the decrement of a
 * prompt's `reply_count` and the People rollup. Those are not repeat-safe, and
 * this event cannot tell a delete our own route already counted from one made
 * elsewhere; doing it here would decrement twice for every listener delete.
 * A reply deleted outside Vox Pop therefore leaves those counters one high
 * until a correct, once-only mechanism exists.
 */
async function onPostDeleted(event: PostDeletedWebhook, log: EventLogContext): Promise<void> {
    await deletePostAppState([event.postId]);
    logger.info(
        { ...log, type: event.type, postId: event.postId, kind: event.kind },
        '[antiphony-webhook] post deleted; app state removed',
    );
}

export { app as antiphonyWebhookRoute };
