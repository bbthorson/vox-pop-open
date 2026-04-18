import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { organizationService } from '@/services/organizations';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/organizations/slug/[slug]
 * Resolves an organization by its public slug, hydrated as an OrganizationView.
 *
 * Public endpoint — auth is optional; when present, `currentUserRole` on the
 * returned view reflects that user's membership role (same semantics as the
 * service). Returns 404 when the slug doesn't match any org.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ slug: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { slug } = await params;
    const requesterId = await getAuthenticatedUid(req);
    const org = await organizationService.getOrganizationBySlug(slug, requesterId ?? undefined);

    if (!org) {
        return NextResponse.json({ success: false, error: 'Organization not found' }, { status: 404 });
    }

    return NextResponse.json({
        success: true,
        data: org,
    });
};

export const GET = withErrorHandler(getHandler);
