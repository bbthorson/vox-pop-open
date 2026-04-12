import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { getAdminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/atproto/disconnect
 * Removes the AT Protocol identity link from the user's profile.
 */
export const POST = protectedRoute(async (_req: NextRequest, { uid }) => {
    const db = getAdminDb();
    await db.collection('users').doc(uid).update({
        bluesky: FieldValue.delete(),
    });

    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });
