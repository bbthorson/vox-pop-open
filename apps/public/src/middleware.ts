import { NextResponse } from 'next/server';

/**
 * Lightweight middleware for the public capture surface. Unlike apps/web's
 * middleware, there is NO auth gate here — every page is anonymous-to-read.
 * Its sole job is clickjacking control: `prompts.` holds the responder session
 * cookie, so it must never be framable by a third-party page.
 *
 * Every page here is `frame-ancestors 'none'`. The embeddable, chrome-less
 * recorder is a SEPARATE app served from the cookie-less embed origin
 * (`embed.voxpop.audio`, apps/embed) — it, not this surface, is what a creator's
 * site frames. The old in-app `?mode=embed` render target was removed in
 * Stream 4 F7 I, so there is no longer a per-route branch and nothing here is
 * ever framable. (This is otherwise static, but stays in middleware so the deny
 * header travels with every response including dynamic routes.)
 */
export function middleware() {
    const response = NextResponse.next();

    // Deny all framing (X-Frame-Options is belt-and-suspenders with CSP
    // frame-ancestors for legacy UAs that don't honour CSP).
    response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    response.headers.set('X-Frame-Options', 'DENY');

    return response;
}

export const config = {
    matcher: [
        // Run on everything except Next internals + static assets.
        '/((?!_next/static|_next/image|favicon.ico|icons|manifest|fonts).*)',
    ],
};
