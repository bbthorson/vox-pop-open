import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase/admin';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { UpdateAuthorDataRequestSchema } from 'shared/api-codecs';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { replyService } from '@/services/replies';
import { promptService } from '@/services/prompts';

export const dynamic = 'force-dynamic';

/**
 * This is the POST handler for the update-author-data API route.
 * It updates the author data for a specific reply in the Firestore database.
 * This is used to add information about the author of the prompt to the reply document.
 */
export const POST = protectedRoute(async (request, { uid }) => {
  const adminDb = getAdminDb();

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = UpdateAuthorDataRequestSchema.safeParse(body);

  if (!validation.success) {
    return NextResponse.json({ status: 'error', message: 'Invalid request body', issues: validation.error.issues }, { status: 400 });
  }

  const { replyId, data } = validation.data;

  // 3. Fetch the Reply to find its parent Prompt
  // Using service to ensure consistency (and it validates existence)
  const replyRecord = await replyService.getReplyRecord(replyId);
  if (!replyRecord) {
    return NextResponse.json({ status: 'error', message: `Reply with ID ${replyId} not found.` }, { status: 404 });
  }

  // 4. Fetch the Prompt to verify ownership
  const promptRecord = await promptService.getPromptRecord(replyRecord.promptId);
  if (!promptRecord) {
    // This handles orphaned replies or inconsistency
    return NextResponse.json({ status: 'error', message: 'Parent prompt not found.' }, { status: 404 });
  }

  // 5. Verify that the authenticated user is the AUTHOR OF THE PROMPT
  // Only the prompt author should be able to annotate replies (rate/tag) in their thread.
  if (promptRecord.authorId !== uid) {
    return NextResponse.json({ status: 'error', message: 'Forbidden: You do not own the prompt for this reply.' }, { status: 403 });
  }

  // 6. Update the reply document with the new data.
  // We use direct Firestore update here or could use a service method if one existed for this specific patch.
  // Since we already validated data via Zod, it's safe to update.
  const replyRef = adminDb.collection('replies').doc(replyId);
  await replyRef.update(data);

  console.log(`[API] Successfully updated author data for reply: ${replyId} by user: ${uid}`);
  return NextResponse.json({ status: 'success' });
}, { rateLimit: RATE_LIMITS.hourly });
