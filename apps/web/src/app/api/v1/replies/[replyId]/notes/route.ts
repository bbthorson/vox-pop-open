import { NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';
import { replyService } from '@/services/replies';
import { promptService } from '@/services/prompts';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

const NoteSchema = z.object({
    notes: z.string(),
});

export const PATCH = protectedRoute<{ replyId: string }>(async (req, { uid, params }) => {
    let body;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
    }

    const validation = NoteSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid request body' }, { status: 400 });
    }

    const reply = await replyService.getReplyRecord(params.replyId);
    if (!reply) {
        return NextResponse.json({ status: 'error', message: 'Reply not found' }, { status: 404 });
    }

    // Verify ownership via prompt
    const prompt = await promptService.getPromptRecord(reply.promptId);
    if (!prompt) {
        return NextResponse.json({ status: 'error', message: 'Prompt not found' }, { status: 404 });
    }

    if (prompt.authorId !== uid) {
        return NextResponse.json({ status: 'error', message: 'Forbidden' }, { status: 403 });
    }

    await replyService.updateReplyNotes(params.replyId, validation.data.notes);

    return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.hourly });
