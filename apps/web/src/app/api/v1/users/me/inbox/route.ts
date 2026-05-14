import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';
import { toReplyViewPublic } from 'shared/types';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/me/inbox
 *
 * Apps/web-private composed view: all replies to the authenticated user's
 * prompts, sorted descending. Server-composed: identity → prompts → batch
 * replies → hydrated ReplyViews.
 *
 * This composition lives here (not on core-api) because "inbox" is a UI
 * concept, not a resource. Core-api exposes the primitives; apps/web
 * composes the view. Mobile clients that want similar semantics compose
 * the same way client-side.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
    // 1. Get user profile (needed as recipient for reply hydration)
    const user = await userService.getUserDataByUid(uid);
    if (!user) {
        return NextResponse.json({ status: 'error', message: 'Profile not found' }, { status: 404 });
    }

    // 2. Fetch all user's prompts
    const prompts = await promptService.getPromptsForUser(uid, 100, undefined, false);
    const promptIds = prompts.map(p => p.record.id);

    if (promptIds.length === 0) {
        return NextResponse.json({ replies: [] });
    }

    // 3. Batch-fetch replies for all prompts (hydrated with author profiles)
    const { searchParams } = new URL(req.url);
    const includeArchived = searchParams.get('includeArchived') === 'true';
    const repliesMap = await replyService.getRepliesForPrompts(promptIds, user, { includeArchived });

    // 4. Flatten and sort by date descending
    const allReplies = Array.from(repliesMap.values())
        .flat()
        .sort((a, b) => {
            const dateA = a.record.createdAt instanceof Date ? a.record.createdAt : new Date(a.record.createdAt);
            const dateB = b.record.createdAt instanceof Date ? b.record.createdAt : new Date(b.record.createdAt);
            return dateB.getTime() - dateA.getTime();
        });

    return NextResponse.json({ replies: allReplies.map(toReplyViewPublic) });
}, { rateLimit: RATE_LIMITS.read });
