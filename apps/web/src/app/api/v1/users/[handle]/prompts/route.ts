import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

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
    const targetUser = await userService.getUserData(handle);
    if (!targetUser) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    const requesterId = await getAuthenticatedUid(req);
    const isOwner = requesterId === targetUser.id;

    const { searchParams } = new URL(req.url);
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const cursor = searchParams.get('cursor') || undefined;

    const prompts = await promptService.getPromptsForUser(
        targetUser.id,
        limit,
        cursor,
        /* publicOnly */ !isOwner,
    );

    return NextResponse.json({
        success: true,
        data: prompts,
        nextCursor: prompts.length === limit ? prompts[prompts.length - 1].record.id : null,
    });
};

export const GET = withErrorHandler(getHandler);
