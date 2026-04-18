import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Query-param validation. Coerces and bounds `limit` so `limit=0` (which
 * would crash the `nextCursor` calculation by accessing `prompts[-1]`)
 * is rejected at the boundary, along with other malformed inputs.
 */
const QuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
    publicOnly: z.preprocess((v) => v === 'true', z.boolean()).default(false),
});

/**
 * GET /api/v1/organizations/[orgId]/prompts
 * Lists prompts in an organization context, hydrated as PromptViews with
 * cursor pagination.
 *
 * Auth-required; the requester must be a member of the org. Non-members
 * get 403 (org prompt lists are internal by default — the public
 * org-profile aggregated endpoint exposes the "live" subset separately).
 *
 * Query params:
 *  - `limit` (default 20, max 100)
 *  - `cursor` (prompt ID — exclusive, last-seen pagination marker)
 *  - `publicOnly=true` to restrict to status==live (default: live-or-archived)
 */
export const GET = protectedRoute<{ orgId: string }>(
    async (req: NextRequest, { uid, params }) => {
        const { orgId } = params;

        const isMember = await organizationService.isMember(orgId, uid);
        if (!isMember) {
            return NextResponse.json({ success: false, error: 'Not a member of this organization' }, { status: 403 });
        }

        const { searchParams } = new URL(req.url);
        const queryResult = QuerySchema.safeParse({
            limit: searchParams.get('limit') ?? undefined,
            cursor: searchParams.get('cursor') ?? undefined,
            publicOnly: searchParams.get('publicOnly') ?? undefined,
        });
        if (!queryResult.success) {
            return NextResponse.json(
                { success: false, error: 'Invalid query parameters', issues: queryResult.error.issues },
                { status: 400 },
            );
        }
        const { limit, cursor, publicOnly } = queryResult.data;

        const prompts = await promptService.getPromptsForOrgContext(orgId, limit, cursor, publicOnly);

        return NextResponse.json({
            success: true,
            data: prompts,
            // Guard against empty results: only compute a cursor when the page
            // is full AND there's at least one prompt to extract the cursor from.
            nextCursor: prompts.length > 0 && prompts.length === limit ? prompts[prompts.length - 1].record.id : null,
        });
    },
    { rateLimit: RATE_LIMITS.read },
);
