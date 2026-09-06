import { OpenAPIHono, z } from '@hono/zod-openapi';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { callAntiphonyJson } from '../../../lib/antiphony-client.js';
import { bumpPromptReach, startPromptReach } from '../../../lib/ports/bindings.js';
import type { AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { logger } from '../../../lib/logger.js';

/**
 * `POST /api/v1/reach` — the audience-reach beacon.
 * `specs/prompt-reach-analytics.md` phase 1.
 *
 * A creator's performance panel has always shown a reply count with no
 * denominator, so it cannot distinguish "the prompt is bad" from "nobody saw
 * it" — two diagnoses with opposite remedies. This is where the denominator
 * comes from.
 *
 * ## Why a client beacon and not the SSR seam
 *
 * `/@handle/:promptId` renders on a Worker and already calls the BFF, so
 * counting there would need no client code at all. It is the wrong seam: the
 * page, the OG card renderer and the oEmbed endpoint all fetch the same prompt,
 * so ONE social unfurl is up to three "views" and zero humans — on the
 * product's primary distribution surface. A creator would post a link, refresh,
 * see 40 views against 0 replies and conclude the prompt flopped.
 *
 * Counting from the client inverts that: crawlers do not run JS, so they
 * exclude themselves for free. It is the same property that makes beacon-based
 * analytics bot-resistant, and it is the entire reason this endpoint exists
 * rather than an `incrementPromptReach` call inside the prompt read.
 *
 * ## Unauthenticated, and what that costs
 *
 * Responders have no account — that is the product (`capture.web-recording`) —
 * so there is no session to require. Precedent: `resolve.ts` is public and
 * rate-limited the same way.
 *
 * The number is therefore inflatable by anyone who can read a network tab.
 * Rate limiting and the per-session client nonce deter accident, not intent,
 * and the design does not pretend otherwise. The constraint that follows is the
 * important part, and it is stated in the spec's § 8:
 *
 *   **Nothing that spends money, gates a tier, bills a customer, or feeds
 *   ranking may read these counters.**
 *
 * A creator inflating their own view count corrupts only their own reading of
 * their own diagnostic. That is an acceptable failure, and it stops being one
 * the moment any of these numbers becomes an input to something else.
 *
 * The other exposure — an unauthenticated write keyed by an attacker-supplied
 * string — is handled structurally rather than by trust: see the handler.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const ReachRequestSchema = z.object({
    promptId: z.string().min(1).max(128).openapi({
        description: 'The Antiphony post id of the prompt that was reached',
        example: '3miadskrlc2n3',
    }),
    kind: z.enum(['view', 'listen']).openapi({
        description:
            'What happened. `view` = the prompt page or embed became visible to a human. ' +
            '`listen` = its audio was played past a meaningful threshold.',
        example: 'view',
    }),
});

const recordReachRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Prompts'],
    operationId: 'recordReach',
    summary: 'Record a prompt view or listen (public beacon)',
    description:
        'Fire-and-forget audience counter behind the creator performance panel. Public and ' +
        'unauthenticated — responders have no account. Always answers 200 with `{ recorded }`: ' +
        'an unknown prompt is `recorded: false`, not a 404, because a beacon must never tell an ' +
        'anonymous caller which post ids exist, and a client that cannot act on the answer should ' +
        'not be handed an error to log.',
    // No auth of any kind. Anonymous callers are the point, so no 401 exists to
    // document.
    security: [],
    // `burst` (20/min) rather than `write` (10 per 15 min): a legitimate reader
    // sends one beacon per prompt per session, but a person browsing a creator's
    // prompts sends several in a minute, and `write`'s window would start
    // dropping real views inside one browsing session.
    middleware: [rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        body: {
            content: { 'application/json': { schema: ReachRequestSchema } },
        },
    },
    responses: {
        200: jsonResponse(
            z.object({
                recorded: z.boolean().openapi({
                    description: 'False when the prompt id does not resolve to a real prompt.',
                }),
            }),
            'Whether the event was counted',
        ),
    },
});

app.openapi(recordReachRoute, async (c) => {
    const { promptId, kind } = c.req.valid('json');

    // ── Bump first, verify only if there is nothing to bump ──────────────────
    //
    // `promptId` is attacker-controlled: this route is public, so a plain upsert
    // would let anyone create unbounded rows in `prompt_app_state` keyed by any
    // string they liked. Gating the INSERT on the post actually existing closes
    // that, and doing it in this order makes the check almost free — it can only
    // run on the FIRST reach event for a prompt, because every later one finds a
    // row and returns here.
    if (await bumpPromptReach(promptId, kind)) {
        return c.json({ success: true as const, data: { recorded: true } }, 200);
    }

    const result = await callAntiphonyJson<AntiphonyPostView>(
        c,
        'GET',
        `/api/v1/posts/${encodeURIComponent(promptId)}`,
    );

    // Not a real post, or not a prompt (a reply has its own reach story and this
    // panel is not it). Either way: write nothing.
    if (!result.ok || !result.data || result.data.kind !== 'prompt') {
        return c.json({ success: true as const, data: { recorded: false } }, 200);
    }

    try {
        await startPromptReach(promptId, kind);
    } catch (error) {
        // A lost beacon is not worth a 500 to somebody who is only trying to
        // read a page. Same posture as `reply-creation.ts` swallowing a failed
        // reply-count increment — except here the caller is anonymous and has
        // nothing to retry with, so the swallow is the whole error handling.
        logger.warn({ err: error, promptId, kind }, 'reach beacon: counter write failed');
        return c.json({ success: true as const, data: { recorded: false } }, 200);
    }

    return c.json({ success: true as const, data: { recorded: true } }, 200);
});

export { app as reachRoute };
