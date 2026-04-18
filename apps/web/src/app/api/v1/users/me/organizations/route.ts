import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/me/organizations
 * Lists every organization the authenticated user is a member of, hydrated
 * as OrganizationViews.
 *
 * Response shape mirrors `organizationService.getUserOrganizations` — an
 * array on `data`.
 */
export const GET = protectedRoute(async (_req: NextRequest, { uid }) => {
    const orgs = await organizationService.getUserOrganizations(uid);
    return NextResponse.json({
        success: true,
        data: orgs,
    });
}, { rateLimit: RATE_LIMITS.read });
