import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import {
    checkIdempotency,
    saveIdempotencyResult,
    failIdempotency,
    IdempotencyInProgressError,
} from '../../../lib/idempotency.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { AudioEmbed } from '../../../lib/openapi-components.js';

/**
 * `POST /api/v1/system/replies` — create-reply on behalf of a caller that
 * can't hold a user session bearer (apps/telephony's IVR flow). System-auth, NOT
 * user-auth — mirrors the `connectors.ts`/`connectors-system.ts`
 * split-by-auth-plane convention. Off the documented public contract by
 * design (plain `Hono`, system-auth), like `connectors-system.ts`.
 *
 * `authorUid` is supplied by the caller: apps/telephony already resolves an
 * inbound phone number to a uid via this BFF's own `call-forwarding-lookup.ts`
 * before calling in here.
 *
 * Note the wire shape is NOT a repoint of the legacy
 * `apps/core-api` `system-replies.ts` (`{authorUid, promptId, audioUrl}`) —
 * `embed` here wants a `BlobRef` (from `POST /api/v1/audio/upload`'s
 * response), not a bare URL. apps/telephony needs its own follow-up change
 * (upload via Antiphony's audio-upload endpoint, then construct the embed
 * from the response) before it can call this; this endpoint builds the
 * correct contract, it doesn't fix that caller.
 */

const CreateSystemReplyRequestSchema = z
    .object({
        authorUid: z.string().min(1),
        parentPostId: z.string().min(1),
        text: z.string().max(3000).default(''),
        embed: AudioEmbed.optional(),
    })
    .refine((d) => d.text.trim().length > 0 || !!d.embed, {
        message: 'Reply must have text or an audio embed',
        path: ['text'],
    });

const app = new Hono();

// No IP-keyed rateLimit here: server-to-server calls from apps/telephony share
// one Worker egress IP, and telephony rate-limits per caller at its own edge.
app.post('/', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    let rawBody: unknown;
    try {
        rawBody = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const validation = CreateSystemReplyRequestSchema.safeParse(rawBody);
    if (!validation.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: validation.error.issues }), 400);
    }
    const { authorUid, parentPostId, text, embed } = validation.data;

    // Idempotency is namespaced by the resolved authorUid — not the calling
    // service's identity — so two different callers can't collide, matching
    // the per-user invariant `idempotency.ts` already enforces.
    try {
        const idem = await checkIdempotency(c, authorUid);
        if (idem) {
            return c.json(idem.cached as object, 200);
        }
    } catch (err) {
        if (err instanceof IdempotencyInProgressError) {
            return c.json(errorEnvelope(c, err.message), 409);
        }
        throw err;
    }

    let result: Awaited<ReturnType<typeof createReplyOrchestrated>>;
    try {
        result = await createReplyOrchestrated(c, {
            authorUid,
            parentPostId,
            text,
            embed,
            idempotencyKey: c.req.header('idempotency-key'),
        });
    } catch (err) {
        await failIdempotency(c, authorUid);
        throw err;
    }

    if (!result.ok) {
        await failIdempotency(c, authorUid);
        return c.json(
            result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            (result.status || 502) as ContentfulStatusCode,
        );
    }

    const responseBody = { success: true as const, data: result.data! };
    await saveIdempotencyResult(c, authorUid, responseBody);

    return c.json(responseBody, 200);
});

export { app as repliesSystemRoute };
