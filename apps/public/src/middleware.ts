import { NextRequest, NextResponse } from 'next/server';

/**
 * Lightweight middleware for the public capture surface. Unlike apps/web's
 * middleware, there is NO auth gate here — every page is anonymous-to-read.
 * Its sole job is dynamic clickjacking control via `frame-ancestors`, which
 * static `next.config.mjs` headers can't express because it branches on the
 * `?mode=embed` query param. See specs/apps-public-split.md § Gotcha 4.
 *
 * `prompts.` holds the responder session cookie, so a wide-open frame policy
 * here is a real clickjacking risk:
 *  - reply-capture prompt pages in `?mode=embed` → framable ONLY by the embed
 *    origin (the apps/embed widget's iframe target).
 *  - everything else (profiles, non-embed prompt pages) → `frame-ancestors 'none'`.
 */

// Prompt pages are `/:handle/:promptId` — exactly two path segments. Only these
// are embeddable (and only in `?mode=embed`). Profiles (`/:handle`) never are.
const EMBEDDABLE_PATTERN = /^\/[^/]+\/[^/]+$/;

// Origin allowed to frame the `?mode=embed` render target — the standalone
// embed widget app (apps/embed). Overridable per environment.
const EMBED_ORIGIN = (
    process.env.NEXT_PUBLIC_EMBED_BASE_URL || 'https://embed.voxpop.phonicfactory.com'
).replace(/\/$/, '');

export function middleware(request: NextRequest) {
    const { pathname, searchParams } = request.nextUrl;

    const response = NextResponse.next();

    const isEmbedMode = searchParams.get('mode') === 'embed';

    if (EMBEDDABLE_PATTERN.test(pathname) && isEmbedMode) {
        // Embed render target: allow only same-origin + the embed widget origin.
        response.headers.set(
            'Content-Security-Policy',
            `frame-ancestors 'self' ${EMBED_ORIGIN}`,
        );
    } else {
        // Default: deny all framing (belt-and-suspenders with X-Frame-Options
        // for legacy UAs that don't honour CSP frame-ancestors).
        response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
        response.headers.set('X-Frame-Options', 'DENY');
    }

    return response;
}

export const config = {
    matcher: [
        // Run on everything except Next internals + static assets.
        '/((?!_next/static|_next/image|favicon.ico|icons|manifest|fonts).*)',
    ],
};
