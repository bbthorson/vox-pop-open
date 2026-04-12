import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { getAdminAuth } from '@/lib/firebase/admin';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { SwitchOrgRequestSchema } from 'shared/api-codecs';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/users/switch-org
 * Switches the user's active org context by updating custom claims.
 * Pass { orgId: null } to switch back to personal context.
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = SwitchOrgRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid data', issues: validation.error.issues }, { status: 400 });
    }

    const { orgId } = validation.data;
    const adminAuth = getAdminAuth();

    if (orgId) {
        // Verify the user is a member of the target org
        const role = await organizationService.getMemberRole(orgId, uid);
        if (!role) {
            return NextResponse.json({ status: 'error', message: 'Not a member of this organization' }, { status: 403 });
        }
    }

    // Build the full org claims by reading all memberships
    const userOrgs = await organizationService.getUserOrganizations(uid);
    const orgsMap: Record<string, string> = {};
    for (const org of userOrgs) {
        if (org.currentUserRole) orgsMap[org.record.id] = org.currentUserRole;
    }

    // Preserve existing non-org claims
    const existingUser = await adminAuth.getUser(uid);
    const existingClaims = existingUser.customClaims || {};

    await adminAuth.setCustomUserClaims(uid, {
        ...existingClaims,
        currentOrg: orgId,
        orgs: orgsMap,
    });

    return NextResponse.json({
        success: true,
        data: { currentOrg: orgId, orgs: orgsMap },
    });
}, { rateLimit: RATE_LIMITS.burst });
