import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { feedService } from '@/services/feeds';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { toReplyViewPublic } from 'shared/types';

export const dynamic = 'force-dynamic';

export const GET = protectedRoute(async (req, { uid }) => {
  const peopleData = await feedService.getPeopleData(uid);
  if (!peopleData) {
    return NextResponse.json({ status: 'error', message: 'Not found' }, { status: 404 });
  }

  // Strip private fields from all reply objects before sending to client
  const sanitizedPromptsWithReplies = peopleData.promptsWithReplies.map(pwr => ({
    ...pwr,
    replies: pwr.replies.map(toReplyViewPublic),
  }));

  return NextResponse.json({
    repliers: peopleData.repliers,
    enrichedRepliers: peopleData.enrichedRepliers,
    promptsWithReplies: sanitizedPromptsWithReplies,
  });
}, { rateLimit: RATE_LIMITS.read });
