import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { UpdateMemberRoleRequestSchema } from 'shared/api-codecs';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/v1/organizations/:orgId/members/:userId
 * Updates a member's role. Requires admin+.
 */
export const PATCH = protectedRoute<{ orgId: string; userId: string }>(async (req, { uid, params }) => {
    const { orgId, userId: targetUserId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin']);

    const body = await req.json();
    const validation = UpdateMemberRoleRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid data', issues: validation.error.issues }, { status: 400 });
    }

    await organizationService.updateMemberRole(orgId, targetUserId, validation.data.role);
    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });

/**
 * DELETE /api/v1/organizations/:orgId/members/:userId
 * Removes a member. Admin+ can remove others, any member can remove themselves (leave).
 */
export const DELETE = protectedRoute<{ orgId: string; userId: string }>(async (req, { uid, params }) => {
    const { orgId, userId: targetUserId } = params;

    // Users can remove themselves (leave), admins can remove others
    const isSelf = uid === targetUserId;
    if (!isSelf) {
        await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin']);
    } else {
        // Verify caller is actually a member
        await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin', 'member']);
    }

    await organizationService.removeMember(orgId, targetUserId);
    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });
