import { OpenAPIHono, z } from '@hono/zod-openapi';
import { CreateReportRequestSchema } from 'shared/api-codecs';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { getAntiphonyPost } from '../../../lib/antiphony-client.js';
import { createContentReport } from '../../../lib/ports/bindings.js';
import { logger } from '../../../lib/logger.js';
import { alertOperatorsOfReport } from '../../../lib/report-alerts.js';
import { runAfterResponse } from '../../../lib/after-response.js';

/**
 * `POST /api/v1/reports` — report a public prompt to Vox Pop's operators.
 * The process behind it is `docs/moderation.md`.
 *
 * ## Public and anonymous
 *
 * Whoever can see a prompt can report it, and most people who see one have no
 * Vox Pop account: the capture surface is built for exactly them. So there is
 * no session to require, and none is recorded when there is one. No reporter
 * id, IP or contact is stored. Anonymity costs the queue the ability to tell a
 * pile-on from a crowd, and it buys reporters the safety of not being known to
 * the person they reported, which is the side that matters more.
 *
 * ## What keeps it bounded
 *
 * - `hourly` (20/hour per client): a person reports a few things, not dozens.
 * - The subject must be a real prompt, read from Antiphony before anything is
 *   written, so nobody can fill the table with rows keyed by made-up ids.
 * - A per-subject cap in the store (`content-reports.ts`) past which reports
 *   are accepted and dropped.
 *
 * The answer is the same whether a report was stored or dropped at the cap, so
 * the route doesn't tell a reporter how many others have reported the prompt.
 *
 * ## Alerts
 *
 * A prompt's first open report pushes to the operators; the rest join a pile
 * they already know about. `lib/report-alerts.ts` holds the throttle and the
 * daily reminder.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const createReportRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Moderation'],
    operationId: 'createReport',
    summary: 'Report a public prompt',
    description:
        'Tells the Vox Pop operators that a prompt should not be there. Public and anonymous: ' +
        'no session is needed, and none is recorded. A report is reviewed by a person; see ' +
        'the moderation process for what happens next.',
    security: [],
    middleware: [rateLimit(RATE_LIMITS.hourly)] as const,
    request: {
        body: {
            content: { 'application/json': { schema: CreateReportRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(
            z.object({
                received: z.literal(true).openapi({ description: 'Always true: the report was received.' }),
            }),
            'The report was received',
        ),
        404: errorResponse('No prompt with that id'),
        503: errorResponse('The prompt could not be checked, so the report was not stored; try again'),
    },
});

app.openapi(createReportRoute, async (c) => {
    const { subjectType, subjectId, reason, details } = c.req.valid('json');

    // Only real prompts can be reported: see the module note.
    const post = await getAntiphonyPost(c, subjectId);
    if (!post.ok && post.status !== 404 && post.status !== 401 && post.status !== 403) {
        logger.warn({ status: post.status, subjectId }, '[reports] Antiphony did not answer');
        return c.json(errorEnvelope(c, 'The report could not be sent. Please try again.'), 503);
    }
    if (!post.ok || !post.data || post.data.kind !== 'prompt') {
        return c.json(errorEnvelope(c, 'No prompt with that id', { code: 'NOT_FOUND' }), 404);
    }

    const outcome = await createContentReport({
        subjectType,
        subjectId,
        reason,
        ...(details ? { details } : {}),
    });
    logger.info({ subjectType, subjectId, reason, outcome }, '[reports] report received');
    // A prompt's first open report alerts the operators (`lib/report-alerts.ts`),
    // after the response so the reporter never waits on a push.
    if (outcome === 'opened') runAfterResponse(c, alertOperatorsOfReport({ subjectId, reason }));
    return c.json({ success: true as const, data: { received: true as const } }, 200);
});

export { app as reportsRoute };
