import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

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
