import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { getAdminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';

export const POST = protectedRoute<{ replyId: string }>(async (req, { uid, params }) => {
    const replyRef = getAdminDb().collection('replies').doc(params.replyId);

    await replyRef.update({
        readBy: FieldValue.arrayUnion(uid)
    });

    return NextResponse.json({ success: true });
});
