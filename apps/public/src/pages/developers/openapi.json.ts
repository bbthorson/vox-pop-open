import type { APIRoute } from 'astro';
import { publicSpec } from '@/lib/developers/public-spec';

/**
 * `/developers/openapi.json`: the public OpenAPI document, emitted as a static
 * file at build time. The Scalar reference reads it, and it is the download
 * link for anyone generating a client.
 *
 * A build-time copy rather than a fetch from the API, so the page cannot show
 * a spec newer than what was built alongside it. See `lib/developers/public-spec.ts`.
 */
export const prerender = true;

export const GET: APIRoute = () =>
  new Response(JSON.stringify(publicSpec, null, 2), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
