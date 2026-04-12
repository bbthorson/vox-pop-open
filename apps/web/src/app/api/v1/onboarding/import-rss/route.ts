import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { rssService } from '@/services/rss';
import { z } from 'zod';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

const ImportRssSchema = z.object({
    url: z.string().url(),
});

/**
 * POST /api/onboarding/import-rss
 * Validates and parses an RSS feed URL.
 * Returns the podcast metadata for preview.
 */
export const POST = protectedRoute(async (req: NextRequest) => {
    // 1. Parse Body
    const body = await req.json();
    const validation = ImportRssSchema.safeParse(body);

    if (!validation.success) {
        return NextResponse.json({ status: 'error', message: 'Invalid URL', issues: validation.error.issues }, { status: 400 });
    }

    const { url } = validation.data;

    // 2. Fetch & Parse RSS
    const rssData = await rssService.parseFeed(url);

    if (!rssData) {
        return NextResponse.json({ status: 'error', message: 'Failed to parse RSS feed. Please check the URL.' }, { status: 422 });
    }

    // 3. Return Data
    return NextResponse.json({
        success: true,
        data: {
            title: rssData.title,
            description: rssData.description,
            image: rssData.image,
            link: rssData.link,
            items: rssData.items?.slice(0, 3) // Preview last 3 items
        }
    });
}, { rateLimit: RATE_LIMITS.standard });
