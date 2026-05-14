import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/handles
 *
 * Returns every public handle (doc IDs of the handles collection).
 *
 * Used by the sitemap generator to enumerate user profile URLs. Public —
 * no auth required; rate-limited by IP. Replaces the legacy
 * `GET /api/v1/handles` endpoint.
 */
const getHandler = async (req: NextRequest) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const handles = await userService.getAllPublicHandles();

    return NextResponse.json({
        success: true,
        data: handles,
    });
};

export const GET = withErrorHandler(getHandler);
