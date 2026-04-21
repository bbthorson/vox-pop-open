import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { feedService } from '@/services/feeds';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/people/list
 *
 * Returns the authenticated user's list of repliers (the "People" / CRM
 * view). Each entry is an `EnrichedReplier` — a public-basic profile
 * plus reply counts, first/last reply timestamps, and (for anonymous
 * phone-replied repliers) a phone number lookup.
 *
 * Auth-required — the endpoint derives the owner from the session; no
 * cross-user queries.
 *
 * Query params:
 *  - `orgId` (optional) — scope the people list to an org context.
 *    Empty string or missing = personal (no-org) context.
 *
 * This is the parity endpoint for `serverProxy.feeds.getPeopleList` in
 * the Phase 3.1 HTTP transport migration.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
    const { searchParams } = new URL(req.url);
    const orgIdRaw = searchParams.get('orgId');
    // Treat missing or empty as null (personal context). Matches the
    // service signature's `orgId?: string | null`.
    const orgId = orgIdRaw && orgIdRaw.length > 0 ? orgIdRaw : null;

    const enrichedRepliers = await feedService.getPeopleList(uid, orgId);

    return NextResponse.json({
        success: true,
        data: enrichedRepliers,
    });
}, { rateLimit: RATE_LIMITS.read });
