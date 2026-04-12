import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { getAdminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';

export const POST = protectedRoute<{ promptId: string }>(async (req: NextRequest, { uid, params }) => {
    const { promptId } = params;

    const repliesRef = getAdminDb().collection('replies');
    const snapshot = await repliesRef.where('promptId', '==', promptId).get();

    if (snapshot.empty) {
        return NextResponse.json({ success: true });
    }

    const batch = getAdminDb().batch();
    snapshot.docs.forEach((doc) => {
        batch.update(doc.ref, {
            readBy: FieldValue.arrayUnion(uid)
        });
    });

    await batch.commit();

    return NextResponse.json({ success: true });
});
