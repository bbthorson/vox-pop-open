import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/organizations/:orgId/invites/:inviteId
 * Accepts an invite. Requires authentication (any user).
 */
export const POST = protectedRoute<{ orgId: string; inviteId: string }>(async (req, { uid, params }) => {
    const { orgId, inviteId } = params;

    const member = await organizationService.acceptInvite(orgId, inviteId, uid);
    return NextResponse.json({ success: true, data: member });
}, { rateLimit: RATE_LIMITS.write });
