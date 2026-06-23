import { NextRequest, NextResponse } from 'next/server';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { rateLimit, RATE_LIMITS } from '@vox-pop/web-api/rate-limit';

export const revalidate = 300;

/**
 * GET /api/oembed?url=...&format=json
 *
 * oEmbed 1.0 endpoint for Vox Pop prompts.
 * Enables auto-embedding on platforms that support oEmbed discovery
 * (WordPress, Slack, Discord, Notion, Surf.Social, etc.).
 *
 * Supports prompt URLs in the form:
 *   https://voxpop.com/@handle/promptId
 *
 * Returns a "rich" type response with an iframe embed.
 *
 * @see https://oembed.com/
 */
export async function GET(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const url = req.nextUrl.searchParams.get('url');
    const format = req.nextUrl.searchParams.get('format') || 'json';
    const maxwidth = parseInt(req.nextUrl.searchParams.get('maxwidth') || '480', 10);
    const maxheight = parseInt(req.nextUrl.searchParams.get('maxheight') || '600', 10);

    if (format !== 'json') {
        return NextResponse.json(
            { error: 'Only JSON format is supported' },
            { status: 501 }
        );
    }

    if (!url) {
        return NextResponse.json(
            { error: 'Missing required "url" parameter' },
            { status: 400 }
        );
    }

    // Parse the prompt URL: /@handle/promptId or /handle/promptId
    const parsed = parsePromptUrl(url);
    if (!parsed) {
        return NextResponse.json(
            { error: 'URL does not match a Vox Pop prompt' },
            { status: 404 }
        );
    }

    const { handle, promptId } = parsed;

    // Resolve handle and fetch prompt. Both calls go through serverProxy →
    // core-api over HTTP (httpImpl); no direct @/services/* imports keeps
    // this route off the firebase-admin chain. Public endpoints both —
    // anonymous oEmbed discovery from WordPress / Slack / Notion etc.
    const [resolution, prompt] = await Promise.all([
        serverProxy.feeds.getCachedHandleResolution(handle),
        serverProxy.prompts.getCachedPromptData(promptId),
    ]);

    if (!resolution || !prompt) {
        return NextResponse.json(
            { error: 'Prompt not found' },
            { status: 404 }
        );
    }

    const authorName = resolution.type === 'user'
        ? (resolution.profile.displayName || `@${resolution.profile.handle}`)
        : resolution.org.record.name;

    const width = Math.min(maxwidth, 480);
    const height = Math.min(maxheight, 600);
    // The unfurl iframe is rendered by the consumer (Slack/Discord/Notion/…) in
    // THEIR origin, so it must point at the embed app — the cookie-less,
    // frame-anywhere recorder. Pointing at `prompts.?mode=embed` (this host)
    // would be refused: prompts. locks `frame-ancestors` to the embed origin
    // only (clickjacking control, see apps/public/src/middleware.ts). This also
    // matches the `<link rel="canonical">` the prompt page emits in embed mode.
    const embedUrl = `${APP_CONFIG.EMBED_BASE_URL}/@${encodeURIComponent(handle)}/${encodeURIComponent(promptId)}`;

    const response = {
        version: '1.0',
        type: 'rich',
        provider_name: APP_CONFIG.NAME,
        provider_url: APP_CONFIG.BASE_URL,
        title: prompt.record.title,
        author_name: authorName,
        author_url: `${APP_CONFIG.BASE_URL}/@${handle}`,
        width,
        height,
        html: `<iframe src="${embedUrl}" width="${width}" height="${height}" frameborder="0" allow="microphone" style="border-radius:8px;border:1px solid #e5e7eb;"></iframe>`,
        thumbnail_url: `${APP_CONFIG.BASE_URL}/@${handle}/${promptId}/opengraph-image`,
        thumbnail_width: 1200,
        thumbnail_height: 630,
    };

    return NextResponse.json(response, {
        headers: {
            'Content-Type': 'application/json+oembed',
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        },
    });
}

/**
 * Parse a Vox Pop prompt URL into handle + promptId.
 * Accepts: https://voxpop.com/@handle/promptId
 *          https://voxpop.com/handle/promptId
 */
function parsePromptUrl(url: string): { handle: string; promptId: string } | null {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split('/').filter(Boolean);

        if (segments.length !== 2) return null;

        let handle = decodeURIComponent(segments[0]).toLowerCase();
        handle = handle.replace(/^@/, '');
        const promptId = segments[1];

        if (!handle || !promptId) return null;

        return { handle, promptId };
    } catch {
        return null;
    }
}
