import { NextRequest, NextResponse } from 'next/server';

/**
 * Verifies that the request originated from the same domain to prevent CSRF.
 * This is critical for endpoints that support Cookie-based authentication and
 * can be triggered via HTML Forms (multipart/form-data or application/x-www-form-urlencoded).
 *
 * Logic:
 * 1. If Authorization header (Bearer) is present, skip check (CSRF not applicable).
 * 2. Check 'Origin' header. If present, must match current origin.
 * 3. Check 'Referer' header. If present, must strictly match current origin or start with origin + '/'.
 * 4. If neither present, block request (fail closed).
 */
/**
 * Build the set of origins we trust for CSRF validation.
 *
 * On Firebase App Hosting (and similar reverse-proxy setups), `req.nextUrl.origin`
 * resolves to the internal Cloud Run service URL, not the custom domain the browser
 * sees. We therefore also accept `NEXT_PUBLIC_BASE_URL` (the canonical public URL)
 * as a valid origin.
 */
function getTrustedOrigins(req: NextRequest): Set<string> {
    const origins = new Set<string>();
    origins.add(req.nextUrl.origin);

    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
    if (baseUrl) {
        try {
            origins.add(new URL(baseUrl).origin);
        } catch { /* invalid URL — skip */ }
    }

    return origins;
}

function matchesAnyOrigin(value: string, trusted: Set<string>): boolean {
    for (const origin of trusted) {
        if (value === origin || value.startsWith(origin + '/')) return true;
    }
    return false;
}

export function verifyOrigin(req: NextRequest): NextResponse | null {
    // Only check for state-changing methods
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return null;

    // Bearer token requests are safe from browser-based CSRF
    const authHeader = req.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
        return null;
    }

    const origin = req.headers.get('origin');
    const referer = req.headers.get('referer');
    const trusted = getTrustedOrigins(req);

    // 1. Check Origin (Preferred for POST)
    if (origin) {
        if (!trusted.has(origin)) {
            console.warn(`[Security] CSRF Block: Origin mismatch. Got '${origin}', expected one of [${[...trusted].join(', ')}]`);
            return NextResponse.json({ status: 'error', message: 'Invalid Origin' }, { status: 403 });
        }
        return null;
    }

    // 2. Check Referer (Fallback)
    if (referer) {
        // Strict check: must be exactly an origin OR start with origin + '/'
        // e.g. origin='https://site.com'
        // referer='https://site.com' (OK)
        // referer='https://site.com/page' (OK)
        // referer='https://site.com.evil.com' (BLOCK)
        if (!matchesAnyOrigin(referer, trusted)) {
            console.warn(`[Security] CSRF Block: Referer mismatch. Got '${referer}', expected one of [${[...trusted].join(', ')}]`);
            return NextResponse.json({ status: 'error', message: 'Invalid Referer' }, { status: 403 });
        }
        return null;
    }

    // 3. Block if missing both (and relying on cookies)
    console.warn('[Security] CSRF Block: Missing Origin and Referer for cookie-authenticated request');
    return NextResponse.json({ status: 'error', message: 'Missing Origin/Referer' }, { status: 403 });
}
