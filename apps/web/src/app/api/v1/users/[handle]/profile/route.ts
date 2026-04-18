import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { feedService } from '@/services/feeds';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/[handle]/profile
 * Returns the aggregated profile-page payload for a user — profile + their
 * prompts + repliers summary.
 *
 * The `handle` path param accepts either a handle or a raw UID (the
 * service's UID-fallback handles both). Public endpoint.
 *
 * Covers both `feedService.getUserProfileData(handle)` and
 * `feedService.getUserProfileDataByUid(uid)` — same shape either way.
 * Returns 404 if the target user can't be resolved.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ handle: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { handle } = await params;
    const data = await feedService.getUserProfileData(handle);

    if (!data) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    return NextResponse.json({
        success: true,
        data,
    });
};

export const GET = withErrorHandler(getHandler);
