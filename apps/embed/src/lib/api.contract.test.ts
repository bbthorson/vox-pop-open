import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mirrorIssues, schemaIssues } from '../../../../vitest-config/wire-contract';
import { ProfileViewSchema, PromptViewSchema } from './api';

/**
 * The embed's lean schemas against what the BFF declares in the committed
 * `apps/vox-pop-api/openapi.json`. The embed cannot import the server's schemas
 * (see the header of `api.ts`), so this is what fails when a field it renders
 * is renamed, dropped or retyped upstream — before an iframe on someone else's
 * site goes blank.
 */

const input = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

describe('embed wire schemas match the BFF', () => {
    it('PromptViewSchema reads GET /api/v1/prompts/{postId}', () => {
        expect(mirrorIssues(input(PromptViewSchema), 'get', '/api/v1/prompts/{postId}')).toEqual([]);
    });

    it('ProfileViewSchema reads GET /api/v1/users/{handle}', () => {
        expect(mirrorIssues(input(ProfileViewSchema), 'get', '/api/v1/users/{handle}')).toEqual([]);
    });
});

/** The checker has teeth: each kind of drift it exists to catch, caught. */
describe('wire-contract checker', () => {
    const server = {
        type: 'object',
        properties: {
            id: { type: 'string' },
            kind: { type: 'string', enum: ['prompt', 'reply', 'quote'] },
            count: { type: 'integer' },
            note: { type: ['string', 'null'] },
        },
        required: ['id', 'kind'],
    };
    const issues = (mirror: z.ZodType) => schemaIssues(input(mirror), server);

    it('accepts a partial, tolerant mirror', () => {
        expect(issues(z.object({ id: z.string(), count: z.number().optional(), note: z.string().nullish() }))).toEqual([]);
    });

    it('reports a field the server does not declare', () => {
        expect(issues(z.object({ title: z.string().optional() }))).toEqual([
            '$.title: the mirror reads it, the server does not declare it',
        ]);
    });

    it('reports a required field the server may omit', () => {
        expect(issues(z.object({ count: z.number() }))).toEqual(['$.count: the mirror requires it, the server may omit it']);
    });

    it('reports an enum value the mirror would reject', () => {
        expect(issues(z.object({ kind: z.enum(['prompt', 'reply']) }))).toEqual([
            '$.kind: server may send ["quote"], mirror rejects it',
        ]);
    });

    it('reports a null the mirror would reject', () => {
        expect(issues(z.object({ note: z.string().optional() }))).toEqual([
            '$.note: server may send null, mirror accepts string',
        ]);
    });
});
