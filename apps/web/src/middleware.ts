import { NextRequest, NextResponse } from 'next/server';
import { decodeJwt } from 'jose';
import {
    REFRESH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    SESSION_REFRESH_THRESHOLD_SECONDS,
} from '@vox-pop/web-api/constants';
import {
    attachRefreshedCookies,
    clearLoginCookies,
    refreshServerSession,
    BROWSER_TOKEN_COOKIE_NAME,
} from '@/lib/auth/server-login';

// Routes that require authentication. Edge-level cookie-presence bounce — a
// cheap 307 before any RSC renders. Must stay in sync with the route groups
// whose layouts call `requireSession()`: (dashboard) and (focus). `/prompts`
// covers /prompts/new.
const PROTECTED_PREFIXES = ['/onboard', '/settings', '/prompts', '/replies', '/relationships', '/people', '/performance'];

// Routes that should never be processed by middleware
const PUBLIC_PREFIXES = [
  '/api/',
  '/login',
  '/dev-login',
  '/auth/',
  '/_next/',
  '/favicon',
  '/manifest',
  '/sw.',
  '/icons/',
];

/**
 * Is this a top-level page navigation, as opposed to an RSC payload fetch,
 * a prefetch, or a subresource?
 *
 * Session refresh is gated on this. Next.js fires several requests per
 * navigation (the document, RSC payloads, prefetches on hover), and refreshing
 * on all of them would spend several refresh tokens concurrently — which the
 * BFF's reuse detection is specifically built to treat as theft. Restricting
 * refresh to the document request reduces the common case to one refresh at a
 * time; the BFF's grace window covers whatever races through anyway.
 *
 * `sec-fetch-dest: document` is sent by every browser we support. `next-router-
 * prefetch` and `RSC` are Next's own markers for the requests we want to skip;
 * they are checked explicitly because a soft navigation's RSC fetch can also
 * carry `sec-fetch-dest: empty` rather than nothing at all.
 */
function isDocumentNavigation(request: NextRequest): boolean {
  const headers = request.headers;
  if (headers.get('next-router-prefetch')) return false;
  if (headers.get('rsc')) return false;
  return headers.get('sec-fetch-dest') === 'document';
}

/**
 * Seconds until the session JWT expires, or null when it carries no usable
 * expiry.
 *
 * `decodeJwt` does NOT verify the signature, and that is correct here: the only
 * decision riding on this value is whether to *attempt* a refresh, and the
 * refresh itself is authorised by the opaque refresh token, not by anything in
 * this payload. Every path that grants access — `requireSession` in RSC, the
 * BFF's `requireAuth` — verifies properly. Forging an early `exp` buys an
 * attacker a refresh attempt with a token they do not have.
 */
function secondsUntilExpiry(sessionJwt: string): number | null {
  try {
    const { exp } = decodeJwt(sessionJwt);
    if (typeof exp !== 'number') return null;
    return exp - Math.floor(Date.now() / 1000);
  } catch {
    // Not a decodable JWT — treat as unusable so the refresh path replaces it.
    return null;
  }
}

/**
 * Refresh the session when it is missing, stale, or close to expiring.
 *
 * Returns a response when it acted (either carrying fresh cookies, or clearing
 * dead ones), and null when there was nothing to do. Doing it here rather than
 * in RSC is not a preference: Server Components cannot set cookies, and
 * middleware is the only place in a Next.js request that can both read the
 * incoming credential and write the outgoing one.
 */
async function maybeRefreshSession(
  request: NextRequest,
  forwardRequest: { request: { headers: Headers } },
): Promise<NextResponse | null> {
  if (!isDocumentNavigation(request)) return null;

  const refreshToken = request.cookies.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshToken) return null;

  // A missing browser token is itself a reason to refresh, even on a session
  // JWT that is nowhere near expiring. Without this the browser stays stuck
  // able to render every page and unable to call a single API — see
  // `attachRefreshedCookies`.
  const browserToken = request.cookies.get(BROWSER_TOKEN_COOKIE_NAME)?.value;

  const sessionJwt = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionJwt && browserToken) {
    const remaining = secondsUntilExpiry(sessionJwt);
    // A decodable token with plenty of life left: nothing to do. A token we
    // could not read (`null`) falls through to refresh, which is the right
    // response to a corrupt cookie.
    if (remaining !== null && remaining > SESSION_REFRESH_THRESHOLD_SECONDS) return null;
  }

  const pair = await refreshServerSession(refreshToken, {
    mintBrowserSession: !browserToken,
  });

  if (!pair) {
    // The refresh token is expired, unknown, or was replayed. Clear everything
    // so the request continues as genuinely signed-out rather than looping on a
    // credential that will never work again.
    return clearLoginCookies(NextResponse.next(forwardRequest));
  }

  const response = attachRefreshedCookies(
    NextResponse.next(forwardRequest),
    pair,
    request.nextUrl.protocol === 'https:',
    browserToken,
  );

  // The freshly-minted JWT is on the *response*. This request's RSC render
  // still reads the old cookie off the request — fine, because we only refresh
  // while the old token is still valid (the threshold is the point of the
  // margin). The exception is a token that had already expired, where the
  // render bounces to /login once and the retry, now carrying the new cookie,
  // succeeds. Rewriting `request.cookies` here would avoid that single bounce
  // but only for the document render, not the RSC fetches beside it.
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Clone request headers and inject x-pathname so downstream RSCs can
  // read the current route via `headers()`. Next.js doesn't expose the
  // pathname to server components natively; middleware injection is the
  // canonical pattern. Downstream consumer: `getRoute()` in
  // `lib/api/server-proxy-timing.ts`, which tags [serverProxy] log
  // entries so Cloud Logging rollups can segment per page.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-pathname', pathname);
  const forwardRequest = { request: { headers: requestHeaders } };

  // The inbox is never embeddable — every route denies framing. (The
  // embeddable /:handle/:promptId prompt pages moved to apps/public, which
  // owns the dynamic frame-ancestors policy. See specs/apps-public-split.md.)

  // Public/static routes: no auth gate, but still deny framing.
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    const response = NextResponse.next(forwardRequest);
    response.headers.set('X-Frame-Options', 'DENY');
    return response;
  }

  // Check if the route is protected (includes root dashboard '/' and focus/alias sub-routes)
  const isProtected =
    pathname === '/' ||
    PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (!isProtected) {
    const response = NextResponse.next(forwardRequest);
    response.headers.set('X-Frame-Options', 'DENY');
    return response;
  }

  // Renew the session before the presence check below, so a user whose 15-minute
  // JWT lapsed between navigations is refreshed in place instead of bounced to
  // /login. This is what makes a short-lived session token invisible to the
  // user (identity phase 2).
  const refreshed = await maybeRefreshSession(request, forwardRequest);
  if (refreshed) {
    refreshed.headers.set('X-Frame-Options', 'DENY');
    return refreshed;
  }

  // For protected routes, check that a session credential exists. Full
  // verification happens in the dashboard layout server component; this is a
  // fast short-circuit to avoid rendering for clearly unauthenticated users.
  //
  // The refresh cookie counts: on a non-document request (an RSC fetch) the
  // block above deliberately does nothing, and bouncing those to /login purely
  // because the short-lived JWT lapsed would break soft navigation for a user
  // whose session is perfectly alive.
  const hasCredential =
    Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value) ||
    Boolean(request.cookies.get(REFRESH_COOKIE_NAME)?.value);
  if (!hasCredential) {
    const loginUrl = new URL('/login', request.url);
    // Preserve the original URL so the sign-in widget can redirect back after auth
    if (pathname !== '/') {
      loginUrl.searchParams.set('redirect', pathname);
    }
    return NextResponse.redirect(loginUrl);
  }

  const response = NextResponse.next(forwardRequest);
  response.headers.set('X-Frame-Options', 'DENY');
  return response;
}

export const config = {
  matcher: [
    // Match all paths except static files and images
    '/((?!_next/static|_next/image|favicon.ico|icons|manifest).*)',
  ],
};
