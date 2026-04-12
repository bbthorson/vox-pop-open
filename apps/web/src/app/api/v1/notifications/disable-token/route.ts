import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { getAdminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';
import { FcmTokenRequestSchema } from '@vox-pop/shared';

export const dynamic = 'force-dynamic';

export const POST = protectedRoute(async (req: NextRequest, { uid }) => {
    const body = await req.json();
    const validation = FcmTokenRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid token' }, { status: 400 });
    }

    const { token } = validation.data;

    const fcmDocRef = getAdminDb().collection('users').doc(uid).collection('private_data').doc('fcm');

    await fcmDocRef.set({
        tokens: FieldValue.arrayRemove(token)
    }, { merge: true });

    return NextResponse.json({ success: true });
});
