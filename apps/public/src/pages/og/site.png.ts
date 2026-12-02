import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { reportError } from 'shared/observability/report-error';
import { fallbackCard } from '@/lib/og/cards';
import { assetFetcherFor, renderOrFallback } from '@/lib/og/render-card';

export const prerender = false;

/**
 * `GET /og/site.png` — default branded 1200×630 OpenGraph card for the
 * marketing pages (`/`, `/pricing`, `/growth`, `/atproto`, `/help`, etc.).
 *
 * Served on demand through the same Satori + Resvg pipeline (and Cloudflare
 * edge cache) as `/og/{handle}.png`, so marketing shares unfurl as a
 * `summary_large_image` card instead of a plain text summary.
 */
export const GET: APIRoute = async ({ url }) => {
    const fetchAsset = assetFetcherFor(url.origin, env);

    return renderOrFallback(fallbackCard(), fetchAsset, url.origin, (err) => {
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-site-render',
            path: url.pathname,
        });
    });
};
