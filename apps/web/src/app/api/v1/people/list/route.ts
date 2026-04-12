import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { feedService } from '@/services/feeds';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const GET = protectedRoute(async (req, { uid }) => {
  const enrichedRepliers = await feedService.getPeopleList(uid);

  return NextResponse.json({ enrichedRepliers });
}, { rateLimit: RATE_LIMITS.read });
