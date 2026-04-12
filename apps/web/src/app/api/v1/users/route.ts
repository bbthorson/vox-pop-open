import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';
import { getAdminDb } from '@/lib/firebase/admin';
import { PublicProfileDtoSchema } from 'shared/types/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/users?limit=20&cursor=<lastHandle>
 * Public user discovery — returns onboarded users with handles.
 */
const getHandler = async (req: NextRequest) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { searchParams } = new URL(req.url);
    const limit = Math.min(parseInt(searchParams.get('limit') || '20', 10), 50);
    const cursor = searchParams.get('cursor');

    const db = getAdminDb();
    let query = db.collection('users')
        .where('handle', '!=', null)
        .orderBy('handle')
        .limit(limit + 1); // Fetch one extra to determine if there's a next page

    if (cursor) {
        query = query.startAfter(cursor);
    }

    const snapshot = await query.get();
    const docs = snapshot.docs;

    const hasMore = docs.length > limit;
    const resultDocs = hasMore ? docs.slice(0, limit) : docs;

    const users = resultDocs.map(doc => {
        const raw = doc.data();
        const data = { ...raw, id: doc.id };
        const parsed = PublicProfileDtoSchema.safeParse(data);
        if (parsed.success) return parsed.data;
        // Fallback for profiles that don't fully validate
        return {
            id: doc.id,
            handle: raw.handle as string,
            displayName: (raw.displayName || raw.handle) as string,
            avatarUrl: (raw.avatarUrl || null) as string | null,
            bio: (raw.bio || null) as string | null,
        };
    });

    const lastDoc = hasMore ? resultDocs[resultDocs.length - 1] : undefined;
    const nextCursor = lastDoc ? (lastDoc.data().handle as string) : undefined;

    return NextResponse.json({ users, nextCursor });
};

export const GET = withErrorHandler(getHandler);
