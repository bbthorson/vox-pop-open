import { defineMiddleware } from 'astro:middleware';
import { reportError } from 'shared/observability/report-error';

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
  let response: Response;

  try {
    response = await next();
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
