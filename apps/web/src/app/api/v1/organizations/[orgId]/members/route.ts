import { NextResponse } from 'next/server';
import { z } from 'zod';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

const AddMemberSchema = z.object({
    userId: z.string().min(1, 'userId is required'),
    role: z.enum(['admin', 'member'], { message: 'role must be admin or member' }),
});

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/organizations/:orgId/members
 * Lists all members. Requires membership.
 */
export const GET = protectedRoute<{ orgId: string }>(async (req, { uid, params }) => {
    const { orgId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin', 'member']);

    const members = await organizationService.getMembers(orgId);
    return NextResponse.json({ success: true, data: members });
});

/**
 * POST /api/v1/organizations/:orgId/members
 * Directly adds a member (admin+). For invite-based flow, use /invites instead.
 */
export const POST = protectedRoute<{ orgId: string }>(async (req, { uid, params }) => {
    const { orgId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin']);

    const body = await req.json();
    const validation = AddMemberSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Validation error', issues: validation.error.issues }, { status: 400 });
    }

    const { userId, role } = validation.data;
    const member = await organizationService.addMember(orgId, userId, role, uid);
    return NextResponse.json({ success: true, data: member });
}, { rateLimit: RATE_LIMITS.write });
