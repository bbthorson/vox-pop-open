import { z } from '@hono/zod-openapi';
import { errorEnvelope } from './error-envelope.js';
import type { ErrorCode } from './error-codes.js';
import type { Context } from 'hono';

/**
 * Schema helpers for OpenAPI route declarations.
 *
 * Wraps the project's success + error envelope shapes (`{ success, data }` /
 * `{ success: false, error, requestId }`) into reusable Zod schemas so each
 * `createRoute` declaration can declare its responses without re-spelling
 * the envelope contract every time.
 *
 * Reuse these across every openapi-instrumented route family.
 */

/**
 * Wraps a payload schema in the standard `{ success: true, data: T }` shape.
 *
 * Usage:
 *   responses: {
 *     200: { content: { 'application/json': { schema: successEnvelope(ProfileViewSchema) } }, description: '...' },
 *   }
 */
function successEnvelope<T extends z.ZodTypeAny>(payload: T) {
    return z.object({
        success: z.literal(true),
        data: payload,
    });
}

/**
 * Standard error-envelope shape. Mirrors `errorEnvelope()` in
 * `./error-envelope.ts` so OpenAPI clients know what to expect on any 4xx/5xx.
 */
const errorEnvelopeSchema = z.object({
    success: z.literal(false),
    error: z.object({
        message: z.string(),
        code: z.string().optional(),
        issues: z.unknown().optional(),
        details: z.unknown().optional(),
        feature: z.string().optional(),
        requiredTier: z.string().optional(),
    }),
    requestId: z.string(),
});

/**
 * A response example, as the caller sees it on the wire — the whole envelope,
 * not just `data`. Optional everywhere; required on public operations by
 * `openapi-contract.test.ts`.
 */
interface ResponseOptions {
    example?: unknown;
}

/**
 * Builds a `responses` entry for a single error status code. Most endpoints
 * use this for 400/401/403/404/409/429/500 declarations.
 */
export function errorResponse(description: string, opts: ResponseOptions = {}) {
    return {
        content: {
            'application/json': {
                schema: errorEnvelopeSchema,
                ...(opts.example !== undefined ? { example: opts.example } : {}),
            },
        },
        description,
    };
}

/**
 * Builds a `responses[200]` entry for a successful JSON payload.
 */
export function jsonResponse<T extends z.ZodTypeAny>(payload: T, description: string, opts: ResponseOptions = {}) {
    return {
        content: {
            'application/json': {
                schema: successEnvelope(payload),
                ...(opts.example !== undefined ? { example: opts.example } : {}),
            },
        },
        description,
    };
}

/**
 * The envelope an error example shows. `requestId` is a placeholder: the real
 * one is per request.
 */
export function errorExample(code: ErrorCode, message: string) {
    return { success: false, error: { message, code }, requestId: 'req_01JABCDEF0123456789' };
}

/**
 * Friendly message for each Zod validation target. Keyed by the
 * `target` field on the @hono/zod-openapi hook result so body / param /
 * header / cookie / form failures surface with their own labels rather
 * than the catch-all "Invalid query parameters".
 */
const VALIDATION_MESSAGES: Record<string, string> = {
    query: 'Invalid query parameters',
    param: 'Invalid path parameters',
    header: 'Invalid request headers',
    cookie: 'Invalid request cookies',
    json: 'Invalid request body',
    form: 'Invalid form data',
};

/**
 * `OpenAPIHono` `defaultHook` that emits the project's `errorEnvelope`
 * shape on request-validation failures (Zod constraints declared via
 * `createRoute({ request: ... })`). Without this, Hono's OpenAPI
 * validator emits a non-standard error shape and clients break.
 *
 * The error message reflects WHICH part of the request failed
 * validation — the result's `target` field carries that. Falls back to
 * a generic "Invalid request" if the target is missing/unknown.
 *
 * Pass to every `new OpenAPIHono({ defaultHook })` instance so the
 * surface stays uniform.
 *
 * Typed loose (matches the library's `Hook<any, E, any, any>` signature
 * for `defaultHook`) so it can be reused across route families with
 * different Variables types without per-instance casting.
 */
interface ZodIssueLike {
    message?: string;
}
type ValidationResult =
    | { success: false; error: { issues: ZodIssueLike[] }; target?: string }
    | { success: true; data: unknown; target?: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const envelopeValidationHook = (result: ValidationResult, c: Context): any => {
    if (!result.success) {
        // Prefer the specific Zod issue message when there's exactly one
        // failure (e.g., "Search query must be at least 2 characters") —
        // it's almost always more useful than the category label.
        // Multi-issue failures fall back to the category since picking
        // one would be misleading; clients can still inspect
        // `error.issues` for the full list.
        const issues = result.error.issues;
        const single = issues.length === 1 ? issues[0]?.message : undefined;
        const category = (result.target && VALIDATION_MESSAGES[result.target]) || 'Invalid request';
        const message = single || category;
        return c.json(
            errorEnvelope(c, message, { code: 'validation_failed' satisfies ErrorCode, issues }),
            400,
        );
    }
};
