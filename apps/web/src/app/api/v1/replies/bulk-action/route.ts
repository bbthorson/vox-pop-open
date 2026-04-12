import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { BulkReplyActionRequestSchema } from 'shared/api-codecs';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { replyService } from '@/services/replies';

export const dynamic = 'force-dynamic';

export const POST = protectedRoute(async (request, { uid }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = BulkReplyActionRequestSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ status: 'error', message: 'Invalid request body', issues: validation.error.issues }, { status: 400 });
  }

  const { replyIds, action } = validation.data;

  switch (action) {
    case 'markRead':
      await replyService.bulkMarkRead(replyIds, uid);
      break;
    case 'archive':
      await replyService.bulkUpdateStatus(replyIds, 'archived', uid);
      break;
    case 'delete':
      await replyService.bulkUpdateStatus(replyIds, 'deleted', uid);
      break;
    case 'restore':
      await replyService.bulkUpdateStatus(replyIds, 'live', uid);
      break;
  }

  return NextResponse.json({ status: 'success', count: replyIds.length });
}, { rateLimit: RATE_LIMITS.write });
