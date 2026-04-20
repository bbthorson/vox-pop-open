import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { toPromptViewPublic } from 'shared/types';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/prompts/[promptId]
 *
 * Returns a prompt by id with an owner-aware projection:
 * - Owner gets the full `PromptView` (includes analytics, moderation, AI
 *   enrichment, transcription).
 * - Anyone else gets `PromptViewPublic` — the same shape stripped of
 *   owner-only enrichment fields.
 *
 * Non-live prompts (archived/deleted/draft) are visible only to the
 * owner; for non-owners they 404 to avoid leaking existence.
 *
 * Auth is optional: no cookie = anonymous viewer = public projection.
 *
 * This is the parity endpoint for `serverProxy.prompts.getCachedPromptData`
 * in the Phase 3.1 HTTP transport migration.
 */
const getHandler = async (
    req: NextRequest,
    { params }: { params: Promise<{ promptId: string }> },
) => {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const { promptId } = await params;
    const prompt = await promptService.getPromptData(promptId);
    if (!prompt) {
        return NextResponse.json({ success: false, error: 'Prompt not found' }, { status: 404 });
    }

    const viewerUid = await getAuthenticatedUid(req);
    const isOwner = viewerUid !== null && viewerUid === prompt.record.authorId;

    // Non-live OR private prompts are owner-only. `visibility` is checked
    // alongside `status` so that a future 'private' visibility (today the
    // hydration path only produces 'public' or 'archived', but the schema
    // accepts 'private'/'unlisted') can't leak via a status=live +
    // visibility=private combination. Return 404 (not 403) for non-owners
    // so the endpoint doesn't leak the promptId's existence.
    if (!isOwner && (prompt.record.status !== 'live' || prompt.visibility === 'private')) {
        return NextResponse.json({ success: false, error: 'Prompt not found' }, { status: 404 });
    }

    return NextResponse.json({
        success: true,
        data: isOwner ? prompt : toPromptViewPublic(prompt),
    });
};

export const GET = withErrorHandler(getHandler);

export const DELETE = protectedRoute<{ promptId: string }>(async (req: NextRequest, { uid, params }) => {
    const { promptId } = params;

    // Rate Limit (20 requests per hour)
    // Note: rate limiting is handled by the wrapper

    // Verify Ownership
    const promptRecord = await promptService.getPromptRecord(promptId);
    if (!promptRecord) {
        return NextResponse.json({ status: 'error', message: 'Prompt not found' }, { status: 404 });
    }

    const isOwner = promptRecord.authorId === uid;
    const isOrgMember = !isOwner && await organizationService.isMember(promptRecord.authorId, uid);
    if (!isOwner && !isOrgMember) {
        return NextResponse.json({ status: 'error', message: 'Forbidden' }, { status: 403 });
    }

    // Delete Prompt
    await promptService.deletePrompt(promptId);

    return NextResponse.json({ success: true, message: 'Prompt deleted' });
}, { rateLimit: RATE_LIMITS.hourly });
