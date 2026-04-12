import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase/admin';
import { protectedRoute } from '@/lib/api/protectedRoute';

export const dynamic = 'force-dynamic';

/**
 * GET /api/handles/check?handle=xyz
 * Checks if a handle is available. Returns { available: boolean }.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
  const handle = req.nextUrl.searchParams.get('handle')?.toLowerCase();
  if (!handle || handle.length < 3 || !/^[a-z0-9_]+$/.test(handle)) {
    return NextResponse.json({ available: false, reason: 'invalid' });
  }

  const adminDb = getAdminDb();
  const handleDoc = await adminDb.collection('handles').doc(handle).get();

  if (!handleDoc.exists) {
    return NextResponse.json({ available: true });
  }

  // If the handle is owned by the current user, it's still "available" to them
  const data = handleDoc.data();
  if (data?.uid === uid) {
    return NextResponse.json({ available: true, owned: true });
  }

  return NextResponse.json({ available: false, reason: 'taken' });
});
