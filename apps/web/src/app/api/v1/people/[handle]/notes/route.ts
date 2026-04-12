import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { getAdminDb } from '@/lib/firebase/admin';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { firestore } from 'firebase-admin';

/**
 * GET /api/people/[handle]/notes
 * Fetches CRM notes/tags for a contact (private to the authenticated user).
 */
export const GET = protectedRoute<{ handle: string }>(async (req, { uid, params }) => {
    const { handle } = params;

    const db = getAdminDb();
    const doc = await db.collection('users').doc(uid).collection('crm').doc(handle).get();

    if (!doc.exists) {
        return NextResponse.json({ notes: '', tags: [] });
    }

    const data = doc.data()!;
    return NextResponse.json({
        notes: data.notes || '',
        tags: data.tags || [],
    });
});

/**
 * POST /api/people/[handle]/notes
 * Updates CRM notes/tags for a contact.
 */
export const POST = protectedRoute<{ handle: string }>(async (req, { uid, params }) => {
    const { handle } = params;

    let body;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ status: 'error', message: 'Invalid JSON' }, { status: 400 });
    }

    const { notes, tags } = body;
    const update: Record<string, unknown> = { lastUpdated: firestore.Timestamp.now() };
    if (typeof notes === 'string') update.notes = notes;
    if (Array.isArray(tags) && tags.every((t: unknown) => typeof t === 'string')) update.tags = tags;

    const db = getAdminDb();
    await db.collection('users').doc(uid).collection('crm').doc(handle).set(update, { merge: true });

    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.burst });
