import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';

import { replyService } from '@/services/replies';
import { toReplyViewPublic } from 'shared/types';

import { promptService } from '@/services/prompts';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

// Validate input body, but we construct the full ReplyRecord for final validation
const CreateReplyRequestSchema = z.object({
  promptId: z.string(),
  // userId is removed from body, strictly derived from session
  audioUrl: z.string().url(),
});

/**
 * GET /api/replies?promptId={id}
 * Fetches replies for a specific prompt.
 */
const getHandler = async (req: NextRequest) => {
  // 1. Rate Limit (60 requests per minute per IP)
  const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
  if (rateLimitResult) return rateLimitResult;

  const { searchParams } = new URL(req.url);
  const promptId = searchParams.get('promptId');

  if (!promptId) {
    return NextResponse.json({ status: 'error', message: 'promptId is required' }, { status: 400 });
  }

  // 1. Fetch the Prompt to verify existence and get authorId
  const prompt = await promptService.getPromptData(promptId);
  if (!prompt) {
    return NextResponse.json({ status: 'error', message: 'Prompt not found' }, { status: 404 });
  }

  // 2. Fetch the Prompt Author (Recipient)
  // ⚡ Bolt Optimization: Use hydrated author from prompt instead of redundant DB fetch.
  // The prompt returned by promptService.getPromptData is already a PromptView with a hydrated author.
  const creator = prompt.author;

  // 3. Determine Viewer (for potential visibility checks)
  const viewerId = await getAuthenticatedUid(req);

  // Map prompt to the shape expected by ReplyService
  const promptForReplyService = {
    id: prompt.record.id,
    authorId: prompt.author.id,
    status: prompt.visibility === 'archived' ? 'archived' : 'live'
  };

  // 4. Fetch Replies
  const includeArchived = searchParams.get('includeArchived') === 'true';
  const replies = await replyService.getRepliesForPrompt(viewerId || '', promptForReplyService, creator, { includeArchived });

  return NextResponse.json({ success: true, replies: replies.map(toReplyViewPublic) });
};

// Wrap the handler with our centralized error handler
export const GET = withErrorHandler(getHandler);

/**
 * POST /api/replies
 * Creates a new reply to a prompt.
 * Errors are handled by protectedRoute which catches ServiceError instances.
 */
export const POST = protectedRoute(async (req, { uid }) => {
  // 1. Parse & Validate Body
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = CreateReplyRequestSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ status: 'error', message: 'Invalid request body', issues: validation.error.issues }, { status: 400 });
  }

  const { promptId, audioUrl } = validation.data;

  // 2. Delegate to Service — errors (NotFoundError, etc.) caught by protectedRoute
  const hydratedReply = await replyService.createReplyTransaction(uid, { promptId, audioUrl });
  return NextResponse.json({ success: true, reply: hydratedReply ? toReplyViewPublic(hydratedReply) : null });
}, { rateLimit: RATE_LIMITS.write });
