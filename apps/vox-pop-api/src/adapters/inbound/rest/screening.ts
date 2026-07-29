import { OpenAPIHono, z } from '@hono/zod-openapi';
import { ScreeningRuleInputSchema, ScreeningRuleUpdateSchema } from 'shared/api-codecs';
import { ScreeningRuleRecordSchema } from 'shared/types/records';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireAuth } from '../../../middleware/auth.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { jsonResponse, errorResponse, envelopeValidationHook } from '../../../lib/openapi-envelopes.js';
import { screeningService } from '../../outbound/firebase/screening-service.js';

/**
 * Screening-allowlist CRUD, mounted at `/api/v1/users/me/screening`.
 *
 *   GET    /            — list the viewer's rules (newest first).
 *   POST   /            — create a manual rule.
 *   PATCH  /:ruleId     — partial update (label / action / e164 / expiresAt).
 *   DELETE /:ruleId     — remove a rule.
 *
 * Canonical user-authored config (tier 1) — like call-forwarding. Phase-1
 * stores + edits rules; the ring-through-vs-async *evaluation* is Phase-2
 * capture-all behavior in apps/telephony. See `specs/consumer-call-app.md` § 5.
 * This feature ships ungated; the paid gate lands in the pre-beta consolidation
 * pass (`docs/feature-gates.md`).
 *
 * Body validation is declarative, so the `defaultHook` emits the 400 envelope —
 * replacing the `c.req.json()` + `safeParse` pair each write handler carried.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

/** Path param shared by the two rule-scoped routes. */
const ruleIdParam = z.object({
    ruleId: z.string().openapi({ description: 'The rule to act on' }),
});

const listRulesRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Screening'],
    operationId: 'listScreeningRules',
    summary: "List the viewer's screening rules",
    description:
        'Every screening rule the viewer owns, newest first. A rule decides whether a known caller ' +
        'rings through (`allow`) or drops straight to async voicemail (`screen`).',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(z.array(ScreeningRuleRecordSchema), "The viewer's rules, newest first"),
    },
});

app.openapi(listRulesRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rules = await screeningService.listRules(uid);
    return c.json({ success: true as const, data: rules }, 200);
});

const createRuleRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Screening'],
    operationId: 'createScreeningRule',
    summary: 'Create a screening rule',
    description:
        'Creates a `manual`-source rule for one E.164 caller number. `expiresAt` makes it a ' +
        'self-expiring exception; omit it for a permanent rule.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        body: {
            content: { 'application/json': { schema: ScreeningRuleInputSchema } },
            description: 'The rule to create',
        },
    },
    responses: {
        200: jsonResponse(ScreeningRuleRecordSchema, 'The created rule'),
        400: errorResponse('Malformed body, or a number that is not E.164'),
    },
});

app.openapi(createRuleRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rule = await screeningService.createRule(uid, c.req.valid('json'));
    return c.json({ success: true as const, data: rule }, 200);
});

const updateRuleRoute = createAppRoute({
    method: 'patch',
    path: '/{ruleId}',
    tags: ['Screening'],
    operationId: 'updateScreeningRule',
    summary: 'Update a screening rule',
    description:
        'Partial update of `label`, `action`, `e164`, or `expiresAt`. Omitted fields are left as they ' +
        'are. Rules are viewer-scoped, so another owner\'s rule id reads as not found.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: ruleIdParam,
        body: {
            content: { 'application/json': { schema: ScreeningRuleUpdateSchema } },
            description: 'The fields to change',
        },
    },
    responses: {
        200: jsonResponse(ScreeningRuleRecordSchema, 'The updated rule'),
        400: errorResponse('Malformed body, or a number that is not E.164'),
        404: errorResponse('No such rule for this viewer'),
    },
});

app.openapi(updateRuleRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { ruleId } = c.req.valid('param');
    // NotFoundError (unknown ruleId) is mapped to 404 by the error handler.
    const rule = await screeningService.updateRule(uid, ruleId, c.req.valid('json'));
    return c.json({ success: true as const, data: rule }, 200);
});

const deleteRuleRoute = createAppRoute({
    method: 'delete',
    path: '/{ruleId}',
    tags: ['Screening'],
    operationId: 'deleteScreeningRule',
    summary: 'Delete a screening rule',
    description:
        'Removes a rule. Idempotent from the caller\'s perspective — the callers this rule covered ' +
        'fall back to the default screening behavior.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: { params: ruleIdParam },
    responses: {
        200: jsonResponse(z.null(), 'Rule deleted'),
        404: errorResponse('No such rule for this viewer'),
    },
});

app.openapi(deleteRuleRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { ruleId } = c.req.valid('param');
    await screeningService.deleteRule(uid, ruleId);
    return c.json({ success: true as const, data: null }, 200);
});

export { app as screeningRoute };
