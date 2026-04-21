import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { toReplyViewPublic } from 'shared/types';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

const QuerySchema = z.object({
    includeArchived: z.preprocess((v) => v === 'true', z.boolean()).default(false),
});

/**
 * GET /api/v1/prompts/[promptId]/replies
 *
 * Returns the replies for a prompt with owner-aware projection:
 * - The prompt's author (`viewer.uid === prompt.authorId`) gets full
 *   `ReplyView[]` including CRM fields (`authorRating`, `authorTags`,
 *   `authorNotes`, `record.notes`, `listenerPhoneNumber`).
 * - Everyone else gets `ReplyViewPublic[]` — same shape stripped of those
 *   four private fields via `toReplyViewPublic`.
 *
 * Auth is optional. Non-live prompts (archived/deleted/draft) return an
 * empty array for non-authors to match the in-process behavior; the
 * author always sees their own replies regardless of status.
 *
 * Prompt-not-found collapses to `[]` rather than 404 — matches the
 * in-process `replyService.getRepliesForPrompt` which silently returns
 * `[]` when the caller passes a bogus prompt. This keeps the transport
 * contract symmetric across in-process vs HTTP modes.
 *
 * This is the parity endpoint for `serverProxy.replies.getRepliesForPrompt`
 * in the Phase 3.1 HTTP transport migration (signature redesigned in the
 * same PR — see commit history).
 */
const getHandler = async (
    req: NextRequest,
    { params }: { params: Promise<{ promptId: string }> },
) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { promptId } = await params;

    const { searchParams } = new URL(req.url);
    const queryResult = QuerySchema.safeParse({
        includeArchived: searchParams.get('includeArchived') ?? undefined,
    });
    if (!queryResult.success) {
        return NextResponse.json(
            { success: false, error: 'Invalid query parameters', issues: queryResult.error.issues },
            { status: 400 },
        );
    }
    const { includeArchived } = queryResult.data;

    const viewerUid = await getAuthenticatedUid(req);

    // Fetch prompt; mirror the in-process contract where a missing or
    // invalid prompt collapses to an empty reply list rather than 404.
    // This keeps the transport symmetric across in-process vs HTTP.
    const prompt = await promptService.getPromptData(promptId);
    if (!prompt) {
        return NextResponse.json({ success: true, data: [] });
    }

    const isAuthor = viewerUid !== null && viewerUid === prompt.record.authorId;

    // Non-live prompts are owner-only. Non-authors get an empty list so
    // the endpoint doesn't reveal reply existence on archived / deleted
    // / draft prompts.
    if (!isAuthor && prompt.record.status !== 'live') {
        return NextResponse.json({ success: true, data: [] });
    }

    // `replyService.getRepliesForPrompt` expects a pre-fetched `prompt`
    // snapshot + the prompt's author as `recipient`. This endpoint owns
    // that orchestration so the `serverProxy` signature can collapse to
    // just `(promptId, viewerUid, options?)`.
    const replies = await replyService.getRepliesForPrompt(
        viewerUid ?? '',
        { id: prompt.record.id, authorId: prompt.record.authorId, status: prompt.record.status },
        prompt.author,
        { includeArchived },
    );

    return NextResponse.json({
        success: true,
        data: isAuthor ? replies : replies.map(toReplyViewPublic),
    });
};

export const GET = withErrorHandler(getHandler);
