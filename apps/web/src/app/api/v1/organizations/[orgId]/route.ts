import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { UpdateOrgRequestSchema } from 'shared/api-codecs';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/organizations/:orgId
 * Returns org details. Requires membership.
 */
export const GET = protectedRoute<{ orgId: string }>(async (req, { uid, params }) => {
    const { orgId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin', 'member']);

    const orgView = await organizationService.getOrganization(orgId, uid);
    if (!orgView) return NextResponse.json({ status: 'error', message: 'Not found' }, { status: 404 });

    return NextResponse.json({ success: true, data: orgView });
});

/**
 * PATCH /api/v1/organizations/:orgId
 * Updates org details. Requires admin+.
 */
export const PATCH = protectedRoute<{ orgId: string }>(async (req, { uid, params }) => {
    const { orgId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin']);

    const body = await req.json();
    const validation = UpdateOrgRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid data', issues: validation.error.issues }, { status: 400 });
    }

    // If slug is being changed, check uniqueness
    if (validation.data.slug) {
        const existing = await organizationService.getOrganizationBySlug(validation.data.slug);
        if (existing && existing.record.id !== orgId) {
            return NextResponse.json({ status: 'error', message: 'Slug already taken' }, { status: 409 });
        }
    }

    const updated = await organizationService.updateOrganization(orgId, validation.data);
    return NextResponse.json({ success: true, data: updated });
}, { rateLimit: RATE_LIMITS.write });
