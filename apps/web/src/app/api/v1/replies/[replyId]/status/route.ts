import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { UpdateReplyStatusRequestSchema } from 'shared/api-codecs';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { replyService } from '@/services/replies';

export const dynamic = 'force-dynamic';

export const PATCH = protectedRoute<{ replyId: string }>(async (request, { uid, params }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = UpdateReplyStatusRequestSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ status: 'error', message: 'Invalid request body', issues: validation.error.issues }, { status: 400 });
  }

  await replyService.updateReplyStatus(params.replyId, validation.data.status, uid);

  return NextResponse.json({ status: 'success' });
}, { rateLimit: RATE_LIMITS.write });
