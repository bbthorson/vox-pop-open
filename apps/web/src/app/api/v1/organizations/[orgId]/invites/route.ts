import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { hydrationService } from '@/services/hydration';
import { CreateOrgInviteRequestSchema } from 'shared/api-codecs';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/organizations/:orgId/invites
 * Creates an invite. Requires admin+.
 */
export const POST = protectedRoute<{ orgId: string }>(async (req, { uid, params }) => {
    const { orgId } = params;

    await organizationService.assertOrgRole(orgId, uid, ['owner', 'admin']);

    const body = await req.json();
    const validation = CreateOrgInviteRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid data', issues: validation.error.issues }, { status: 400 });
    }

    const inviteRecord = await organizationService.createInvite(orgId, {
        email: validation.data.email,
        role: validation.data.role,
        invitedBy: uid,
    });

    const inviteView = await hydrationService.hydrateInvite(inviteRecord);

    return NextResponse.json({ success: true, data: inviteView });
}, { rateLimit: RATE_LIMITS.write });
