import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { getAdminDb } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import { BadgeResetRequestSchema } from '@vox-pop/shared';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = BadgeResetRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid type' }, { status: 400 });
    }

    const { type } = validation.data;
    const userRef = getAdminDb().collection('users').doc(uid);

    if (type === 'new_replier') {
        await userRef.update({
            newReplierCount: 0,
            lastSeenAt: firestore.Timestamp.now()
        });
    } else if (type === 'unread_reply') {
        await userRef.update({
            unreadReplyCount: 0,
            lastSeenAt: firestore.Timestamp.now()
        });
    }

    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });
