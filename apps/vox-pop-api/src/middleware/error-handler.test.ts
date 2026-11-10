import { describe, it, expect } from 'vitest';
import { OpenAPIHono, z } from '@hono/zod-openapi';
import { createRoute } from '@hono/zod-openapi';
import { ValidationError } from 'shared/errors';
import { errorHandler } from './error-handler.js';
import { envelopeValidationHook, jsonResponse, errorResponse } from '../lib/openapi-envelopes.js';

/**
 * The split this file pins: a bad *request* is a 400 that names what was wrong
 * with it; a schema mismatch on *our* side (a database row, an upstream
 * response) is a 500 that names nothing.
 */

const RowSchema = z.object({ secret_internal_column: z.string() });

function app() {
    const a = new OpenAPIHono({ defaultHook: envelopeValidationHook });
    a.onError(errorHandler);

    a.get('/row', (c) => {
        // What `parseRows` does with a row that does not match its schema.
        RowSchema.parse({ secret_internal_column: 42 });
        return c.json({ success: true as const, data: null });
    });

    a.get('/service-error', () => {
        throw new ValidationError('Cannot merge a person into themselves');
    });

    a.openapi(
        createRoute({
            method: 'post',
            path: '/validated',
            request: { body: { content: { 'application/json': { schema: z.object({ name: z.string().min(3) }) } } } },
            responses: { 200: jsonResponse(z.null(), 'ok'), 400: errorResponse('Invalid request') },
        }),
        (c) => c.json({ success: true as const, data: null }, 200),
    );
    return a;
}

describe('errorHandler', () => {
    it('answers a ZodError thrown while parsing internal data with a generic 500 and no issues', async () => {
        const res = await app().request('/row');

        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text).not.toContain('secret_internal_column');
        const body = JSON.parse(text);
        expect(body.success).toBe(false);
        expect(body.error).toEqual({ message: 'Internal Server Error', code: 'internal_error' });
        expect(body.issues).toBeUndefined();
    });

    it('still answers a request-validation failure with a 400 and its issues', async () => {
        const res = await app().request('/validated', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'ab' }),
        });

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('validation_failed');
        expect(JSON.stringify(body)).toContain('name');
    });

    it('still maps a ServiceError to its own status and message', async () => {
        const res = await app().request('/service-error');

        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toBe('Cannot merge a person into themselves');
    });
});
