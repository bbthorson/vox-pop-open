
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withErrorHandler } from '@/lib/api/withErrorHandler';
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';
import { rssService } from '@/services/rss';

const ParseSchema = z.object({
    url: z.string().url(),
});

async function handler(req: NextRequest) {
    // Rate Limit (Relaxed for this utility)
    const ip = req.headers.get('x-forwarded-for') || 'unknown';
    const limitResult = await rateLimit(req, RATE_LIMITS.hourly, `parse_rss_${ip}`);

    if (limitResult) return limitResult;

    const body = await req.json();
    const { url } = ParseSchema.parse(body);

    const summary = await rssService.parseFeed(url);

    if (!summary) {
        return NextResponse.json({
            status: 'error',
            message: 'Failed to parse RSS feed or invalid URL'
        }, { status: 400 });
    }

    return NextResponse.json({
        status: 'success',
        data: {
            title: summary.title,
            description: summary.description,
            image: summary.image,
            link: summary.link
        }
    });
}

export const POST = withErrorHandler(handler);
