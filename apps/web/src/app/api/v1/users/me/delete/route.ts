import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { getAdminDb } from '@/lib/firebase/admin';
import { getAdminAuth } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const DeleteSchema = z.object({
    confirm: z.literal(true, { errorMap: () => ({ message: 'Confirmation required' }) }),
});

/**
 * POST /api/v1/users/me/delete
 * Soft-deletes (deactivates) the authenticated user's account.
 * - Sets status to 'deactivated' with timestamp
 * - Releases the handle for reuse
 * - Revokes all Firebase Auth refresh tokens
 * - Does NOT delete the user doc, prompts, replies, or org memberships
 */
export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = DeleteSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ error: 'Must include { confirm: true } to delete account' }, { status: 400 });
    }

    try {
        const db = getAdminDb();
        const adminAuth = getAdminAuth();

        // 1. Fetch user doc to get the handle
        const userDoc = await db.collection('users').doc(uid).get();
        const userData = userDoc.data();
        const handle = userData?.handle;

        // 2. Deactivate the user record
        await db.collection('users').doc(uid).update({
            status: 'deactivated',
            deactivatedAt: FieldValue.serverTimestamp(),
        });

        // 3. Release the handle so it can be reclaimed
        if (handle) {
            await db.collection('handles').doc(handle).delete();
        }

        // 4. Revoke all Firebase Auth refresh tokens (invalidates all sessions)
        await adminAuth.revokeRefreshTokens(uid);

        return NextResponse.json({
            success: true,
            message: 'Account deactivated. Your data has been preserved but your account is no longer active.',
        });
    } catch (error) {
        console.error('[Delete Account] Error:', error);
        return NextResponse.json({ error: 'Failed to deactivate account' }, { status: 500 });
    }
}, { rateLimit: RATE_LIMITS.write });
