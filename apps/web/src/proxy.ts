import { NextRequest, NextResponse } from 'next/server';
import {
    REFRESH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
} from '@vox-pop/bff-client/constants';
import { adminHost, isAdminHostRequest } from '@/lib/admin-host';
import {
    decideSession,
    hasAnyLoginCookie,
    type SessionCookies,
} from '@vox-pop/bff-client/session-policy';
import {
    attachRefreshedCookies,
    clearLoginCookies,
    refreshServerSession,
    type SessionResponse,
} from '@/lib/auth/server-login';

// Next 16 renamed middleware to "proxy": this file was `middleware.ts`
// exporting `middleware()`. The rename also moves it from the edge runtime to
// Node.js, the only runtime a proxy can run on. Nothing here depended on edge:
// the one jose import, `jose/jwt/decode` in session-policy, is WebCrypto-only
// in jose v6, and OpenNext bundles a Node proxy into the Worker like any other
// server code. Next still names the protocol headers `x-middleware-*`.

// Routes that require authentication. Proxy-level gate — a cheap 307 before any
// RSC renders. Must stay in sync with the route groups whose layouts call
// `requireSession()`: (dashboard) and (focus). `/prompts` covers /prompts/new.
const PROTECTED_PREFIXES = ['/inbox', '/onboard', '/settings', '/prompts', '/replies', '/relationships', '/people', '/performance'];

// Routes that should never be processed by the proxy.
//
// `/login` is deliberately NOT here. It used to be, and that is half of why the
// redirect loop below could not self-heal: /login is where every failed gate
// lands, so it is the one public route that must still be able to clear a dead
// credential. See `handleLoginRoute`.
const PUBLIC_PREFIXES = [
  '/api/',
  '/dev-login',
  '/auth/',
  '/_next/',
  '/favicon',
  '/manifest',
  '/sw.',
  '/icons/',
];

type AdminRouteDecision =
    | { kind: 'block'; response: NextResponse }
    | { kind: 'admin'; rewriteUrl?: URL };

/**
 * Bind the `(admin)` route group to its hostname, both ways.
 *
 * Returns a decision when the request is bound to admin handling, and null to
 * fall through to the normal pipeline.
 *
 *   - **On the admin host**, every non-exempt path is rewritten under `/admin`,
 *     so `admin.voxpop.audio/users` serves `(admin)/admin/users`. The console
 *     gets clean URLs without a second copy of the app.
 *   - **Off the admin host**, `/admin*` 404s — a path prefix that used to work
 *     must stop working the moment the hostname exists, or the isolation the
 *     move buys is one bookmark away from being bypassed.
 *
 * Static and API paths are exempt from the rewrite: `/_next/*` and `/api/*` are
 * served identically on both hosts, and rewriting them under `/admin` would
 * break every asset and same-origin route on the console.
 *
 * A null `adminHost()` is the sanctioned interim — the console stays at
 * `/admin` on the inbox host, still receiving silent session refresh without
 * redirecting to `/login` (preserving 404 stealth).
 */
function routeAdminHost(request: NextRequest): AdminRouteDecision | null {
    const host = adminHost();
    const { pathname } = request.nextUrl;

    if (!host) {
        return pathname === '/admin' || pathname.startsWith('/admin/')
            ? { kind: 'admin' }
            : null;
    }

    if (!isAdminHostRequest(request.headers.get('host'))) {
        // 404 rather than a redirect to the admin host: a prober on the inbox
        // host should learn nothing, and a redirect would announce both that
        // the console exists and where it lives.
        return pathname === '/admin' || pathname.startsWith('/admin/')
            ? { kind: 'block', response: new NextResponse('Not Found', { status: 404 }) }
            : null;
    }

    if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return null;
    if (pathname === '/admin' || pathname.startsWith('/admin/')) return { kind: 'admin' };
    // `/login` serves itself on the console's hostname rather than rewriting to
    // a `(admin)/admin/login` that does not exist.
    //
    // This is the console's only door. The admin layout answers `notFound()`
    // for anyone who is not an allowlisted admin — deliberately, so a prober
    // learns nothing (§ 3.5) — which means it never bounces an operator to a
    // sign-in page. They navigate here directly, and the ceremony has to run on
    // THIS origin: session cookies are host-only, so a login completed on the
    // inbox host mints a cookie the console's origin cannot read.
    if (pathname === '/login') return null;

    const url = request.nextUrl.clone();
    url.pathname = pathname === '/' ? '/admin' : `/admin${pathname}`;
    return { kind: 'admin', rewriteUrl: url };
}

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

function readSessionCookies(request: NextRequest): SessionCookies {
  return {
    sessionJwt: request.cookies.get(SESSION_COOKIE_NAME)?.value,
    refreshToken: request.cookies.get(REFRESH_COOKIE_NAME)?.value,
  };
}

function denyFraming<T extends NextResponse>(response: T): T {
  // The inbox is never embeddable — every route denies framing. (The
  // embeddable /:handle/:promptId prompt pages moved to apps/public, which
  // owns the dynamic frame-ancestors policy. See specs/apps-public-split.md.)
  response.headers.set('X-Frame-Options', 'DENY');
  return response;
}

/**
 * Bounce to the sign-in page **with every login cookie cleared**.
 *
 * Two things about this are load-bearing, and both were wrong before.
 *
 * The cookies are cleared on a *redirect* response rather than on
 * `NextResponse.next()`. The old code cleared on `next()` and let the request
 * carry on to a render that then redirected on its own — which made delivery of
 * those `Set-Cookie` headers depend on Next merging middleware cookies through
 * a render-issued redirect. When they did not land, the browser kept a dead
 * `__session`, a dead `vp_refresh`, and a live `vp_browser_token`, and looped
 * until the user cleared their cookies by hand. A redirect built here carries
 * its own headers and cannot lose them.
 *
 * And it clears **both**, not just the one this gate reads. That mattered most
 * when there were three and the readable one was what the login widget consulted
 * — leaving it behind while bouncing to /login was precisely the instruction "go
 * to /login and then come straight back". Phase 4 collapsed the readable copy
 * into `__session`, so the trap is gone; clearing everything is still the rule,
 * because a live refresh token under a cleared session is the same shape of bug.
 */
function bounceToLogin(request: NextRequest): NextResponse {
  const loginUrl = new URL('/login', request.url);
  const { pathname } = request.nextUrl;
  // Preserve the original URL so the sign-in widget can redirect back after auth.
  if (pathname !== '/') {
    loginUrl.searchParams.set('redirect', pathname);
  }
  return clearLoginCookies(denyFraming(NextResponse.redirect(loginUrl)));
}

/**
 * Make the freshly-minted credentials visible to *this* request's render.
 *
 * Without this the render reads the old cookie off the request while the new
 * one rides out on the response, so a user returning to an expired 15-minute
 * JWT gets bounced to /login once even though middleware just renewed them
 * successfully. That bounce is what fed the redirect loop: it delivered a
 * signed-in-looking browser to the one page that disagreed about what
 * signed-in means.
 *
 * Mutating `request.cookies` rewrites the forwarded `cookie` header — the
 * documented Next.js pattern, and the reason `forwardedHeaders` is re-synced
 * from it afterwards rather than built once up front. It fixes the document
 * render only, not the RSC fetches racing alongside it, and that is enough:
 * the document render is the one that would have redirected.
 */
function forwardFreshCredentials(
  request: NextRequest,
  forwardedHeaders: Headers,
  pair: SessionResponse,
): void {
  request.cookies.set(SESSION_COOKIE_NAME, pair.accessToken);
  // Optional on the wire because the BFF's responder tier has no refresh token.
  // apps/web is always a creator so this is always set in practice; the guard is
  // the type system's, not a real branch.
  if (pair.refreshToken) request.cookies.set(REFRESH_COOKIE_NAME, pair.refreshToken);

  const rewritten = request.headers.get('cookie');
  if (rewritten) forwardedHeaders.set('cookie', rewritten);
}

/**
 * `/login` — the terminus of every failed gate, and therefore the one place a
 * stale credential must not survive.
 *
 * We never redirect *away* from here, however healthy the session looks: that
 * decision needs the user's profile (onboarded or not), which is a BFF call the
 * widget already makes. Middleware's job is narrower — make sure that when the
 * visitor arrives signed-out, they arrive *actually* signed-out, with no
 * leftover browser token for the widget to misread.
 */
function handleLoginRoute(
  request: NextRequest,
  forwardRequest: { request: { headers: Headers } },
): NextResponse {
  const response = denyFraming(NextResponse.next(forwardRequest));
  const cookies = readSessionCookies(request);

  if (decideSession(cookies).action === 'sign-out' && hasAnyLoginCookie(cookies)) {
    clearLoginCookies(response);
  }

  return response;
}

export async function proxy(request: NextRequest) {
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

  // Hostname binding for the operator console. Runs before every other branch:
  // when the console has its own host, which host a request arrived on decides
  // what it may reach at all, and no later check should be able to override it.
  const adminRouting = routeAdminHost(request);
  if (adminRouting?.kind === 'block') return denyFraming(adminRouting.response);

  if (adminRouting?.kind === 'admin') {
    const respondAdmin = () =>
      adminRouting.rewriteUrl
        ? NextResponse.rewrite(adminRouting.rewriteUrl, forwardRequest)
        : NextResponse.next(forwardRequest);

    // Silently refresh expired access tokens on admin document navigations so
    // operators don't hit a 404 after 15 minutes. Never redirect to /login on
    // sign-out or rejected refresh — `(admin)/layout.tsx` answers `notFound()`
    // to preserve 404 stealth.
    const cookies = readSessionCookies(request);
    const decision = decideSession(cookies);

    if (decision.action === 'refresh' && isDocumentNavigation(request)) {
      const result = await refreshServerSession(decision.refreshToken);
      if (result.ok) {
        forwardFreshCredentials(request, requestHeaders, result.pair);
        const response = respondAdmin();
        attachRefreshedCookies(response, result.pair, request.nextUrl.protocol === 'https:');
        return denyFraming(response);
      }
      if (result.reason === 'rejected') {
        return clearLoginCookies(denyFraming(respondAdmin()));
      }
      // Transient BFF failure: preserve cookies and let the render proceed.
      return denyFraming(respondAdmin());
    }

    return denyFraming(respondAdmin());
  }

  if (pathname.startsWith('/login')) {
    return handleLoginRoute(request, forwardRequest);
  }

  // Public/static routes: no auth gate, but still deny framing.
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return denyFraming(NextResponse.next(forwardRequest));
  }

  // Check if the route is protected (includes root dashboard '/' and focus/alias sub-routes)
  const isProtected =
    pathname === '/' ||
    PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (!isProtected) {
    return denyFraming(NextResponse.next(forwardRequest));
  }

  // One policy, shared with /login above and with the login widget's own
  // loop-breaker, so the two ends of a redirect can no longer disagree about
  // whether this browser is signed in. See `@vox-pop/bff-client/session-policy`.
  const cookies = readSessionCookies(request);
  const decision = decideSession(cookies);

  if (decision.action === 'sign-out') {
    return bounceToLogin(request);
  }

  // Renew before rendering, so a user whose 15-minute JWT lapsed between
  // navigations is refreshed in place instead of bounced. This is what makes a
  // short-lived session token invisible to the user (identity phase 2).
  //
  // Non-document requests deliberately skip the refresh and fall through to the
  // render: their JWT may well have lapsed, but the session is alive (the
  // policy said `refresh`, not `sign-out`), and bouncing an RSC fetch to /login
  // would break soft navigation for a perfectly valid session.
  if (decision.action === 'refresh' && isDocumentNavigation(request)) {
    const result = await refreshServerSession(decision.refreshToken);

    if (!result.ok) {
      if (result.reason === 'transient') {
        // Upstream blip / timeout: do not wipe a healthy refresh cookie.
        // Forward the request so the page or client-side retry can recover.
        return denyFraming(NextResponse.next(forwardRequest));
      }
      // The refresh token is expired, unknown, or was replayed. This credential
      // can never work again, so end the session cleanly rather than looping on
      // it.
      return bounceToLogin(request);
    }

    forwardFreshCredentials(request, requestHeaders, result.pair);

    const response = NextResponse.next(forwardRequest);
    attachRefreshedCookies(response, result.pair, request.nextUrl.protocol === 'https:');
    return denyFraming(response);
  }

  return denyFraming(NextResponse.next(forwardRequest));
}

export const config = {
  matcher: [
    // Match all paths except static files and images
    '/((?!_next/static|_next/image|favicon.ico|icons|manifest).*)',
  ],
};
