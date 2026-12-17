import { AsyncLocalStorage } from 'node:async_hooks';
import { defineMiddleware } from 'astro:middleware';
import { extractClientIp } from '@vox-pop/bff-client/rate-limit';
import { setClientIpResolver } from '@vox-pop/bff-client/server-proxy-http';
import { reportError } from 'shared/observability/report-error';

/**
 * Per-request visitor IP for upstream `serverProxy` calls.
 *
 * Worker-to-Worker `fetch()` requests from `vox-pop-public` to `vox-pop-api`
 * arrive with Cloudflare's shared egress IP (`2a06:98c0:3600::103`), which
 * collapsed every public pageview and every bot probe into a single 60/min BFF
 * rate-limit bucket. Storing the incoming request's extracted IP in
 * `AsyncLocalStorage` lets `serverProxy` forward it alongside
 * `SYSTEM_AUTH_TOKEN_PUBLIC` so the BFF rate-limits per visitor.
 */
const requestClientIp = new AsyncLocalStorage<string | null>();
setClientIpResolver(() => requestClientIp.getStore() ?? null);

/**
 * Clickjacking control for the ON-DEMAND routes. Unlike apps/web's middleware
 * there is NO auth gate here — every page is anonymous-to-read. Its sole job is
 * making sure `prompts.`, which carries the responder session cookie, is never
 * framable by a third-party page.
 *
 * The embeddable, chrome-less recorder is a SEPARATE app served from the
 * cookie-less embed origin (embed.voxpop.audio, apps/embed) — it, not this
 * surface, is what a creator's site frames. So nothing here is ever framable.
 *
 * ⚠️ This covers on-demand routes ONLY. Astro runs middleware at BUILD time for
 * prerendered pages, so it cannot set a response header on the static marketing
 * pages — the Astro migration relied on it for everything and left those pages
 * bare. `public/_headers` carries the same two headers for those; the pair must
 * stay in step.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const ip = extractClientIp(context.request);
  const clientIp = ip === 'unknown' ? null : ip;
  let response: Response;

  try {
    response = await requestClientIp.run(clientIp, () => next());
  } catch (error) {
    // Server-side error reporting, restored. `src/instrumentation.ts` did this
    // via Next's `onRequestError` hook; the migration left the file in place
    // importing from 'next', where nothing could ever call it, so uncaught SSR
    // errors stopped reaching GCP Error Reporting entirely. Re-thrown so Astro
    // still renders its own error response.
    reportError(error instanceof Error ? error : new Error(String(error)), {
      source: 'public-server',
      path: context.url.pathname,
      method: context.request.method,
    });
    throw error;
  }

  // Deny all framing (X-Frame-Options is belt-and-suspenders with CSP
  // frame-ancestors for legacy UAs that don't honour CSP).
  response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');

  return response;
});
