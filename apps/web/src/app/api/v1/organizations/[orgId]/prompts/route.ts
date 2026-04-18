import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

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
 *  - `limit` (default 20)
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
        const limit = parseInt(searchParams.get('limit') || '20', 10);
        const cursor = searchParams.get('cursor') || undefined;
        const publicOnly = searchParams.get('publicOnly') === 'true';

        const prompts = await promptService.getPromptsForOrgContext(orgId, limit, cursor, publicOnly);

        return NextResponse.json({
            success: true,
            data: prompts,
            nextCursor: prompts.length === limit ? prompts[prompts.length - 1].record.id : null,
        });
    },
    { rateLimit: RATE_LIMITS.read },
);
