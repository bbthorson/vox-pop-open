import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mirrorIssues } from '../../vitest-config/wire-contract';
import {
    ComposedReplyViewWireSchema,
    OrgPromptSummaryWireSchema,
    PromptSummaryWireSchema,
} from './antiphony-view-adapter';

/**
 * The web tier's mirrors of the BFF's composed reads, against the committed
 * `apps/vox-pop-api/openapi.json` — the same check apps/mobile and apps/embed
 * run on theirs (`vitest-config/wire-contract.ts`).
 */

const input = (schema: z.ZodType) => z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

describe('bff-client wire mirrors match the BFF', () => {
    it('PromptSummaryWireSchema reads GET /api/v1/prompts/{postId}', () => {
        expect(mirrorIssues(input(PromptSummaryWireSchema), 'get', '/api/v1/prompts/{postId}')).toEqual([]);
    });

    it('OrgPromptSummaryWireSchema reads the items of GET /api/v1/organizations/{orgId}/prompts', () => {
        const page = z.object({ items: z.array(OrgPromptSummaryWireSchema), nextCursor: z.string().nullable() });
        expect(mirrorIssues(input(page), 'get', '/api/v1/organizations/{orgId}/prompts')).toEqual([]);
    });

    it('ComposedReplyViewWireSchema reads the items of GET /api/v1/replies/feed', () => {
        const feed = z.object({ items: z.array(ComposedReplyViewWireSchema), nextCursor: z.string().nullable() });
        expect(mirrorIssues(input(feed), 'get', '/api/v1/replies/feed')).toEqual([]);
    });
});
