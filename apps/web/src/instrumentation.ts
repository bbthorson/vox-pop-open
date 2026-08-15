import type { Instrumentation } from 'next';
import { reportError } from 'shared/observability/report-error';
import { setRouteResolver } from '@vox-pop/bff-client/server-proxy-timing';
import { setBearerTokenResolver } from '@vox-pop/bff-client/server-proxy-http';
import { SESSION_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import { installRedirectErrorShim } from '@/lib/atproto/redirect-error-shim';

/**
 * Teach `serverProxy`'s timing logs how to label the current route.
 *
 * `next/headers` is Next-only, so it cannot live in `packages/bff-client` — that
 * package is shared with apps/public, which is Astro on Cloudflare Workers, and
 * the static import dragged Next's request-async-storage runtime into its Worker
 * bundle (and broke any build that did not install `next`). The read belongs
 * here, in the one app where it works.
 *
 * `register()` runs once per server start, before any request is served, so the
 * resolver is always in place by the time a `[serverProxy]` line is emitted. The
 * resolver itself is called per-request — `headers()` is request-scoped, so it
 * must not be invoked here at startup.
 *
 * `x-pathname` is injected by src/middleware.ts on every `NextResponse.next()`
 * branch; contexts that bypass middleware fall through to 'unknown' upstream.
 */
export function register(): void {
  /**
   * Must run before anything can issue a fetch — `register()` is Next's only
   * hook that is guaranteed to complete before the first request is served,
   * which is exactly the guarantee a global patch needs.
   *
   * A no-op on Node/App Hosting, where `redirect: 'error'` already works; it
   * feature-detects and only engages on workerd. See the module header for why
   * the AT Proto OAuth client leaves no seam other than the `Request`
   * constructor.
   */
  installRedirectErrorShim();

  setRouteResolver(async () => {
    const { headers } = await import('next/headers');
    const h = await headers();
    return h.get('x-pathname') ?? 'unknown';
  });

  /**
   * How `serverProxy` authenticates its upstream BFF calls, for the same reason
   * as above — `next/headers` cannot live in the shared package.
   *
   * Order matters: the `Authorization` header FIRST, session cookie second.
   * The SSR pipeline sets the header, and reading only the cookie would make
   * the viewer check in `fetchViewerProfile` silently fail there — which would
   * quietly disable the BFF route for every profile read. Returns the RAW token,
   * no `Bearer ` prefix.
   *
   * Both lookups are individually guarded: `headers()` throws outside a request
   * scope, `cookies()` throws in some edge contexts, and either one failing
   * should fall through rather than abort the read.
   */
  setBearerTokenResolver(async () => {
    const { cookies, headers } = await import('next/headers');

    try {
      const fromHeader = (await headers()).get('authorization');
      if (fromHeader) return fromHeader.replace(/^Bearer\s+/i, '');
    } catch {
      // Outside a request scope — fall through to the cookie.
    }

    try {
      return (await cookies()).get(SESSION_COOKIE_NAME)?.value ?? null;
    } catch {
      return null;
    }
  });
}

/**
 * Next.js server instrumentation. `onRequestError` fires for every uncaught
 * error in RSC renders and route handlers — server-side, where the real stack
 * is still attached (Next strips the message to a `digest` before it reaches
 * the client `error.tsx`). We forward it to GCP Error Reporting via the shared
 * log-based reporter. Client-side errors are reported separately by the error
 * boundaries POSTing to /api/client-error.
 */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  reportError(err, {
    source: 'web-server',
    path: request.path,
    method: request.method,
    routeType: context.routeType,
    routePath: context.routePath,
  });
};
