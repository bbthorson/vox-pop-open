import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/prompts/public/[handle]/[promptId]
 * Public endpoint — no authentication required.
 * Returns { user: ProfileView, prompt: PromptView } for the mobile app's public prompt screen.
 */
const getHandler = async (
    req: NextRequest,
    context: { params: Promise<{ handle: string; promptId: string }> }
) => {
    // 1. Rate Limit (IP-based, no auth key)
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    // 2. Extract and sanitize params
    const { handle: rawHandle, promptId } = await context.params;
    const handle = rawHandle
        ? decodeURIComponent(rawHandle).toLowerCase().replace(/^@/, '')
        : '';

    if (!handle || !promptId) {
        return NextResponse.json(
            { status: 'error', message: 'Missing handle or promptId' },
            { status: 400 }
        );
    }

    // 3. Look up user and prompt in parallel (independent reads)
    const [user, prompt] = await Promise.all([
        userService.getUserData(handle),
        promptService.getPromptData(promptId),
    ]);

    if (!user || !prompt) {
        return NextResponse.json(
            { status: 'error', message: 'Prompt not found' },
            { status: 404 }
        );
    }

    // 5. Verify prompt belongs to this user and is live
    if (prompt.record.authorId !== user.id || prompt.record.status !== 'live') {
        return NextResponse.json(
            { status: 'error', message: 'Prompt not found' },
            { status: 404 }
        );
    }

    // 6. Return public data
    return NextResponse.json({
        success: true,
        data: { user, prompt },
    });
};

export const GET = withErrorHandler(getHandler);
