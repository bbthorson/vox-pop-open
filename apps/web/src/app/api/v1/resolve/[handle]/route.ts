import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { feedService } from '@/services/feeds';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/resolve/[handle]
 * Resolves a handle string to either a user profile or an organization.
 *
 * Response shape mirrors `feedService.resolveHandle` for clean deserialization
 * by the Phase 3 HTTP serverProxy:
 *   { success: true, data: { type: 'user', profile } | { type: 'org', org } | null }
 *
 * Public — no auth required.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ handle: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { handle } = await params;
    const resolution = await feedService.resolveHandle(handle);

    return NextResponse.json({
        success: true,
        data: resolution,
    });
};

export const GET = withErrorHandler(getHandler);
