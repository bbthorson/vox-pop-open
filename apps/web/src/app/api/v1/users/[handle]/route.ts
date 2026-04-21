import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { toProfileViewBasic } from 'shared/types';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/[handle]
 *
 * Returns a user profile by handle or uid with an owner-aware projection:
 * - Self viewer (`viewer.uid === targetUser.id`) gets the full profile
 *   including PII (email, phoneNumber, lastSeenAt, settings, etc.).
 * - Everyone else gets a `ProfileViewBasic`-shaped projection — PII
 *   (email, phone, reply counts, settings) and admin fields
 *   (blockedUsers, reportCount, isBanned) are stripped.
 *
 * Auth is optional. Handle slot accepts a handle OR a raw UID (service
 * falls back to UID lookup).
 *
 * This is the parity endpoint for `serverProxy.users.getCachedUserByUid`,
 * `serverProxy.users.getCachedUserData`, and `serverProxy.users.getUserDataByUid`
 * in the Phase 3.1 HTTP transport migration — one endpoint, three service
 * methods.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ handle: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { handle } = await params;

    const targetUser = await userService.getUserData(handle);
    if (!targetUser) {
        return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    const viewerUid = await getAuthenticatedUid(req);
    const isSelf = viewerUid !== null && viewerUid === targetUser.id;

    return NextResponse.json({
        success: true,
        data: isSelf ? targetUser : toProfileViewBasic(targetUser),
    });
};

export const GET = withErrorHandler(getHandler);
