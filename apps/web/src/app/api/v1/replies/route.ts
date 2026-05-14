import { NextRequest, NextResponse } from 'next/server';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';

import { replyService } from '@/services/replies';
import { toReplyViewPublic } from 'shared/types';

import { promptService } from '@/services/prompts';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';
import {
  consumePendingUpload,
  resolvePendingUpload,
} from '@/services/pending-uploads';

export const dynamic = 'force-dynamic';

// Create-reply accepts EITHER `audioUrl` (on-domain flow: client has already
// uploaded via the authenticated /audio/upload endpoint) OR `pendingUploadId`
// (embed-redirect flow: the iframe uploaded anonymously to /audio/upload-pending
// before redirecting the top frame here). Exactly one must be present.
const CreateReplyRequestSchema = z.object({
  promptId: z.string(),
  audioUrl: z.string().url().optional(),
  pendingUploadId: z.string().optional(),
}).refine(
  (data) => !!data.audioUrl !== !!data.pendingUploadId,
  { message: 'Provide exactly one of audioUrl or pendingUploadId' }
);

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
  const isOwner = !!viewerId && viewerId === prompt.record.authorId;

  // Visibility gate. Mirrors apps/core-api/src/routes/replies.ts:117 — return
  // 404 unless owner OR (status='live' AND not private). Without this, the
  // status mapping below conflates `visibility` with `status` and lets
  // non-owners read replies on private prompts (flagged by Gemini on PR #364).
  if (!isOwner && (prompt.record.status !== 'live' || prompt.visibility === 'private')) {
    return NextResponse.json({ status: 'error', message: 'Prompt not found' }, { status: 404 });
  }

  // Map prompt to the shape expected by ReplyService. Use the actual `status`
  // field; `visibility` is a separate concept (public/private) and the gate
  // above already covers the private case.
  const promptForReplyService = {
    id: prompt.record.id,
    authorId: prompt.author.id,
    status: prompt.record.status,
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

  const { promptId, audioUrl: directAudioUrl, pendingUploadId } = validation.data;

  // Resolve which audioUrl to use for the reply. For the pending-upload path,
  // we look up the record (which includes a prompt-scope check) and use its
  // stored audioUrl; the pending row is deleted only after the reply is
  // successfully created so a transient failure preserves the upload.
  let audioUrl: string;
  if (pendingUploadId) {
    const pending = await resolvePendingUpload(pendingUploadId, promptId);
    if (!pending) {
      return NextResponse.json(
        { status: 'error', message: 'Pending upload not found, expired, or does not match this prompt' },
        { status: 404 }
      );
    }
    audioUrl = pending.audioUrl;
  } else {
    // Refined schema guarantees audioUrl is present when pendingUploadId is not.
    audioUrl = directAudioUrl!;
  }

  // 2. Delegate to Service — errors (NotFoundError, etc.) caught by protectedRoute
  const hydratedReply = await replyService.createReplyTransaction(uid, { promptId, audioUrl });

  // Consume the pending record after a successful reply. Fire-and-forget:
  // TTL sweep catches any orphans if this fails.
  if (pendingUploadId) {
    void consumePendingUpload(pendingUploadId);
  }

  return NextResponse.json({ success: true, reply: hydratedReply ? toReplyViewPublic(hydratedReply) : null });
}, { rateLimit: RATE_LIMITS.write });
