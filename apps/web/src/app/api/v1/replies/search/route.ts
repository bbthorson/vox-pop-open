import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { replyService } from '@/services/replies';
import { toReplyViewPublic } from 'shared/types';

export const dynamic = 'force-dynamic';

export const GET = protectedRoute(async (req, { uid }) => {
  const { searchParams } = new URL(req.url);
  const query = searchParams.get('q');

  if (!query || query.length < 2) {
    return NextResponse.json({ status: 'error', message: 'Search query must be at least 2 characters' }, { status: 400 });
  }

  const filters: Parameters<typeof replyService.searchReplies>[2] = {
    promptId: searchParams.get('promptId') || undefined,
    status: (searchParams.get('status') as 'live' | 'archived' | 'all') || 'live',
    readStatus: (searchParams.get('readStatus') as 'read' | 'unread' | 'all') || 'all',
  };

  const dateFrom = searchParams.get('dateFrom');
  if (dateFrom) filters.dateFrom = new Date(dateFrom);

  const dateTo = searchParams.get('dateTo');
  if (dateTo) filters.dateTo = new Date(dateTo);

  const results = await replyService.searchReplies(uid, query, filters);

  return NextResponse.json({ replies: results.map(toReplyViewPublic), query });
}, { rateLimit: RATE_LIMITS.read });
