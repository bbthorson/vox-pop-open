import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase/admin';
import { protectedRoute } from '@/lib/api/protectedRoute';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/users/me/handle/available?candidate=xyz
 *
 * Handle availability check for the authenticated viewer. Returns:
 *   - `{ available: true }` — handle is free
 *   - `{ available: true, owned: true }` — already owned by the viewer
 *   - `{ available: false, reason: 'invalid' | 'taken' }` — not usable
 *
 * Replaces `GET /api/v1/handles/check?handle=xyz`. Query param renamed
 * `handle` → `candidate` so it reads as "is this candidate handle
 * available for me to claim" rather than overloading "handle" with both
 * the viewer's existing handle and the proposed new one.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
  const candidate = req.nextUrl.searchParams.get('candidate')?.toLowerCase();
  if (!candidate || candidate.length < 3 || !/^[a-z0-9_]+$/.test(candidate)) {
    return NextResponse.json({ available: false, reason: 'invalid' });
  }

  const adminDb = getAdminDb();
  const handleDoc = await adminDb.collection('handles').doc(candidate).get();

  if (!handleDoc.exists) {
    return NextResponse.json({ available: true });
  }

  const data = handleDoc.data();
  if (data?.uid === uid) {
    return NextResponse.json({ available: true, owned: true });
  }

  return NextResponse.json({ available: false, reason: 'taken' });
});
