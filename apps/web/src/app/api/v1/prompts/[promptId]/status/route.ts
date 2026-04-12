import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';
import { promptService } from '@/services/prompts';
import { organizationService } from '@/services/organizations';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const PATCH = protectedRoute<{ promptId: string }>(async (req: NextRequest, { uid, params }) => {
    const { promptId } = params;

    // Validate Body
    const body = await req.json();
    const StatusUpdateSchema = z.object({
        status: z.enum(['live', 'archived']),
    });

    const validation = StatusUpdateSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid status' }, { status: 400 });
    }

    const { status } = validation.data;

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

    // Update Status
    await promptService.updatePromptStatus(promptId, status);

    return NextResponse.json({ success: true, status });
}, { rateLimit: RATE_LIMITS.write });
