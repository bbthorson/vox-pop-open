import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { userService } from '@/services/users';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

// Validate only fields allowed for update
const UpdateUserSchema = z.object({
    displayName: z.string().max(50).optional(),
    handle: z.string().max(30).optional(),
    bio: z.string().max(160).optional(),
    email: z.string().email().optional(),
    avatarUrl: z.string().url().optional(),
    usageIntent: z.string().optional(),
    rssFeedUrl: z.string().url().optional(),
}).partial();

/**
 * PATCH /api/users/me
 * Updates the authenticated user's profile.
 */
export const PATCH = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = UpdateUserSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid request', issues: validation.error.issues }, { status: 400 });
    }

    const updates = validation.data;

    // Filter out undefined values
    const cleanUpdates = Object.fromEntries(
        Object.entries(updates).filter(([, v]) => v !== undefined)
    );

    if (Object.keys(cleanUpdates).length === 0) {
        return NextResponse.json({ success: true, message: "No changes" });
    }

    // Use userService.updateUserProfile for all updates (handles transactional handle swaps)
    try {
        await userService.updateUserProfile(uid, cleanUpdates);
    } catch (error: unknown) {
        if (error instanceof Error && error.message === "Handle is already taken") {
            return NextResponse.json(
                { status: 'error', message: 'Handle is already taken' },
                { status: 409 }
            );
        }
        throw error;
    }

    return NextResponse.json({
        success: true,
        updates: cleanUpdates
    });
}, { rateLimit: RATE_LIMITS.write });


/**
 * GET /api/users/me
 * Returns the authenticated user's profile.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
    const profile = await userService.getUserDataByUid(uid);
    if (!profile) {
        return NextResponse.json({ status: 'error', message: 'Profile not found' }, { status: 404 });
    }

    return NextResponse.json(profile);
});
