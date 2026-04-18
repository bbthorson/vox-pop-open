import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { feedService } from '@/services/feeds';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/organizations/slug/[slug]/profile
 * Returns the aggregated org-profile-page payload — org details, public
 * (live) prompts in the org context, and RSS summary if configured.
 *
 * Public endpoint. Returns 404 if the slug doesn't resolve.
 *
 * Covers `feedService.getOrgProfileData(slug)`.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ slug: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { slug } = await params;
    const data = await feedService.getOrgProfileData(slug);

    if (!data) {
        return NextResponse.json({ success: false, error: 'Organization not found' }, { status: 404 });
    }

    return NextResponse.json({
        success: true,
        data,
    });
};

export const GET = withErrorHandler(getHandler);
