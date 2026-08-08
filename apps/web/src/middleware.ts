import { NextRequest, NextResponse } from 'next/server';

const SESSION_COOKIE_NAME = '__session';

// Routes that require authentication (cookie must exist). Edge-level
// cookie-presence bounce — a cheap 307 before any RSC renders. Must stay in
// sync with the route groups whose layouts call `requireSession()`:
// (dashboard) and (focus). `/prompts` covers /prompts/new.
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

export function middleware(request: NextRequest) {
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

  // For protected routes, check that the session cookie exists.
  // Full verification happens in the dashboard layout server component;
  // this is a fast short-circuit to avoid rendering for clearly unauthenticated users.
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!sessionCookie) {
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
