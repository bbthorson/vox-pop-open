import { NextRequest, NextResponse } from 'next/server';

const SESSION_COOKIE_NAME = '__session';

// Routes that require authentication (cookie must exist)
const PROTECTED_PREFIXES = ['/dashboard', '/onboard'];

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

// Public prompt pages follow the /:handle/:promptId pattern and must be embeddable
// via the <vox-pop-prompt> widget. All other routes deny framing.
const EMBEDDABLE_PATTERN = /^\/[^/]+\/[^/]+$/;

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public/static routes still need X-Frame-Options
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    const response = NextResponse.next();
    response.headers.set('X-Frame-Options', 'DENY');
    return response;
  }

  // Set X-Frame-Options on all non-embeddable routes
  const isEmbeddable = EMBEDDABLE_PATTERN.test(pathname);

  // Check if the route is protected
  const isProtected = PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (!isProtected) {
    const response = NextResponse.next();
    if (!isEmbeddable) {
      response.headers.set('X-Frame-Options', 'DENY');
    }
    return response;
  }

  // For protected routes, check that the session cookie exists.
  // Full verification happens in the dashboard layout server component;
  // this is a fast short-circuit to avoid rendering for clearly unauthenticated users.
  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!sessionCookie) {
    const loginUrl = new URL('/login', request.url);
    // Preserve the original URL so LoginWidget can redirect back after auth
    if (pathname !== '/') {
      loginUrl.searchParams.set('redirect', pathname);
    }
    return NextResponse.redirect(loginUrl);
  }

  const response = NextResponse.next();
  response.headers.set('X-Frame-Options', 'DENY');
  return response;
}

export const config = {
  matcher: [
    // Match all paths except static files and images
    '/((?!_next/static|_next/image|favicon.ico|icons|manifest).*)',
  ],
};
