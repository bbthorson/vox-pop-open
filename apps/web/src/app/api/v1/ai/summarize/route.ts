/**
 * @proprietary Tier 2 — AI summarization endpoint. Requires Vertex AI.
 */
import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { z } from 'zod';
import { aiService } from '@/services/ai';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

const SummarizeRequestSchema = z.object({
    text: z.string().min(1),
});

export const POST = protectedRoute(async (req: NextRequest) => {
    let body;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ status: 'error', message: 'Invalid JSON body' }, { status: 400 });
    }

    const validation = SummarizeRequestSchema.safeParse(body);
    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid request body' }, { status: 400 });
    }

    const summary = await aiService.summarizeText(validation.data.text);

    return NextResponse.json({ success: true, summary });
}, { rateLimit: RATE_LIMITS.write });
