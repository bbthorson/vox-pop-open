import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { userService } from '@/services/users';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { PublicProfileDtoSchema, ActorViewSchema } from 'shared/types/api';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/users/[handle]
 * Fetches a user profile.
 * Returns ActorView if the requester is the target user.
 * Returns PublicProfileDto otherwise.
 */
const getHandler = async (req: NextRequest, { params }: { params: Promise<{ handle: string }> }) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { handle } = await params;

    // 1. Fetch Target User
    const targetUser = await userService.getUserData(handle);
    if (!targetUser) {
        return NextResponse.json({ status: 'error', message: 'User not found' }, { status: 404 });
    }

    // 2. Determine Requester Identity (supports both Bearer token and session cookie)
    const requesterId = await getAuthenticatedUid(req);

    // 3. Context Check & Response
    if (requesterId === targetUser.id) {
        // Requester is the target user -> Return full ActorView
        return NextResponse.json({
            success: true,
            user: ActorViewSchema.parse(targetUser),
            viewType: 'ActorView'
        });
    } else {
        // Requester is someone else or anonymous -> Return PublicProfileDto
        return NextResponse.json({
            success: true,
            user: PublicProfileDtoSchema.parse(targetUser),
            viewType: 'PublicProfileDto'
        });
    }
};

export const GET = withErrorHandler(getHandler);
