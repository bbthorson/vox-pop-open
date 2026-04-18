import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Query-param validation. Coerces and bounds `limit` so `limit=0` (which
 * would crash the `nextCursor` calculation by accessing `prompts[-1]`)
 * is rejected at the boundary, along with other malformed inputs.
 */
const QuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional(),
});

/**
 * GET /api/v1/users/[handle]/prompts
 * Lists a user's prompts, hydrated as PromptViews.
 *
 * The `handle` path param accepts either a handle (source of truth in the
 * `handles` collection) or a raw UID — userService.getUserData has a
 * UID-fallback, so either resolves to the same user.
 *
 * Public endpoint with visibility-aware filtering:
 *  - If the requester IS the target user: returns live + archived prompts
 *  - Otherwise (including unauthenticated): returns only live prompts
 *
 * Mirrors the logic in feedService.getUserFeed so the Phase 3 HTTP cutover
 * doesn't need to change call-site behavior.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ handle: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { handle } = await params;

    const { searchParams } = new URL(req.url);
    const queryResult = QuerySchema.safeParse({
        limit: searchParams.get('limit') ?? undefined,
        cursor: searchParams.get('cursor') ?? undefined,
    });
    if (!queryResult.success) {
        return NextResponse.json(
            { success: false, error: 'Invalid query parameters', issues: queryResult.error.issues },
            { status: 400 },
        );
    }
    const { limit, cursor } = queryResult.data;

    const targetUser = await userService.getUserData(handle);
    if (!targetUser) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    const requesterId = await getAuthenticatedUid(req);
    const isOwner = requesterId === targetUser.id;

    const prompts = await promptService.getPromptsForUser(
        targetUser.id,
        limit,
        cursor,
        /* publicOnly */ !isOwner,
    );

    return NextResponse.json({
        success: true,
        data: prompts,
        // Guard against empty results: only compute a cursor when the page is
        // full AND there's at least one prompt to extract the cursor from.
        nextCursor: prompts.length > 0 && prompts.length === limit ? prompts[prompts.length - 1].record.id : null,
    });
};

export const GET = withErrorHandler(getHandler);
