import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { feedService } from '@/services/feeds';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { toReplyViewPublic } from 'shared/types';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/people/[handle]/replies
 * Fetches all replies from a specific person across the authenticated user's prompts.
 */
export const GET = protectedRoute<{ handle: string }>(async (req, { uid, params }) => {
    const { handle } = params;

    const result = await feedService.getPersonReplies(uid, handle);

    return NextResponse.json({
        replies: result.replies.map(toReplyViewPublic),
        promptTitles: result.promptTitles,
    });
}, { rateLimit: RATE_LIMITS.read });
