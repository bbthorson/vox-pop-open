import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { protectedRouteWithOrg } from '@/lib/api/protectedRoute';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { checkIdempotency, saveIdempotencyResult } from '@/lib/api/idempotency';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { CreatePromptRequestSchema } from 'shared/api-codecs';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/prompts
 * Fetches prompts for the authenticated user with cursor-based pagination.
 */
export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
    const { searchParams } = new URL(req.url);
    const limit = parseInt(searchParams.get('limit') || '20', 10);
    const cursor = searchParams.get('cursor') || undefined;

    const prompts = await promptService.getPromptsForUser(uid, limit, cursor);

    return NextResponse.json({
        success: true,
        data: prompts,
        nextCursor: prompts.length === limit ? prompts[prompts.length - 1].record.id : null
    });
});

/**
 * POST /api/v1/prompts
 * Creates a new prompt with audio.
 * Unified handler with Zod validation, rate limiting, and idempotency.
 */
export const POST = protectedRouteWithOrg(async (req: NextRequest, { auth, uid }) => {
    const currentUserId = uid;

    // If user is in org context, verify they're still a member
    if (auth.currentOrg) {
        const isMember = await organizationService.isMember(auth.currentOrg, currentUserId);
        if (!isMember) {
            return NextResponse.json({ status: 'error', message: 'Not a member of active organization' }, { status: 403 });
        }
    }

    // Idempotency Check
    try {
        const cachedResponse = await checkIdempotency(req);
        if (cachedResponse) {
            return NextResponse.json(cachedResponse);
        }
    } catch (e: unknown) {
        const errorMessage = e instanceof Error ? e.message : 'Idempotency check failed';
        return NextResponse.json({ status: 'error', message: errorMessage }, { status: 409 });
    }

    // Parse Data (Support both JSON and FormData)
    let rawData: unknown;
    const contentType = req.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
        rawData = await req.json();
    } else if (contentType.includes('multipart/form-data')) {
        const formData = await req.formData();
        rawData = {
            title: formData.get('title'),
            description: formData.get('description') || undefined,
            audioUrl: formData.get('audioUrl'),
            setAsGreeting: formData.get('setAsGreeting'),
        };
    } else {
        return NextResponse.json({ status: 'error', message: 'Unsupported Content-Type' }, { status: 400 });
    }

    // Validate with Zod
    const validation = CreatePromptRequestSchema.safeParse(rawData);
    if (!validation.success) {
        return NextResponse.json({
            status: 'error',
            message: 'Validation failed',
            issues: validation.error.issues
        }, { status: 400 });
    }

    const { title, description, audioUrl, setAsGreeting } = validation.data;

    // Create Prompt — user is always the author, org is the context
    const authorId = currentUserId;
    const orgId = auth.currentOrg || null;
    const splitResult = await promptService.validateAndCreatePrompt({
        title,
        description: description || '',
        audioUrl,
        authorId,
        orgId,
        createdBy: currentUserId,
    });

    // Handle Greeting Update (best effort)
    if (setAsGreeting) {
        try {
            const inboxId = `inbox_${currentUserId}`;
            await promptService.updatePrompt(inboxId, { audioUrl });
        } catch (err) {
            console.error(`[CreatePrompt] Failed to update inbox greeting:`, err);
        }
    }

    const responseBody = { success: true, promptId: splitResult.id };

    // Save Idempotency Result
    await saveIdempotencyResult(req, responseBody);

    return NextResponse.json(responseBody);
}, { rateLimit: RATE_LIMITS.write });
