/**
 * The HTML shell for the API reference served at `GET /docs`.
 *
 * ── Why a CDN shell rather than `@scalar/hono-api-reference` ────────
 * The BFF ships as a SINGLE bundle onto a Cloudflare Worker: wrangler bundles
 * `src/worker.ts` (`wrangler.jsonc`'s `main`), and `npm run build:cf` is
 * `wrangler deploy --dry-run`, which CI runs on every push. The Hono
 * integration package embeds the entire Scalar UI, so adopting it would bake a
 * multi-megabyte documentation viewer into the deployed bundle of an API
 * service, paid for on every cold start by every request that is not a human
 * reading docs.
 *
 * That argument got STRONGER when this moved off Cloud Run. There, an oversized
 * image cost startup latency and nothing else. Workers enforce a bundle-size
 * limit at deploy time, so the same weight is a hard ceiling rather than a slow
 * one — which is precisely what the `--dry-run` step exists to catch before it
 * reaches Workers Builds.
 *
 * This shell is ~20 lines, adds no dependency, and renders the exact same
 * reference. If the CDN dependency ever becomes a problem (an air-gapped
 * environment, or a policy against third-party script origins), swapping to the
 * bundled package is a one-file change with no route or contract impact — but
 * check it against the size limit above first.
 *
 * The version is PINNED. `@latest` would let a Scalar release change this page
 * without a deploy — fine for a toy, wrong for something the team reads to
 * understand the API contract.
 */

/** Pinned deliberately — see the note above. Bump intentionally. */
const SCALAR_VERSION = '1.63.0';

/**
 * Reads the same `/openapi.json` the service emits, so the reference cannot
 * drift from the spec: there is one document, rendered, not a second copy.
 */
export const DOCS_HTML = `<!doctype html>
<html>
  <head>
    <title>Vox Pop BFF — API reference</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <!-- Internal reference: not for indexing. -->
    <meta name="robots" content="noindex, nofollow" />
  </head>
  <body>
    <script
      id="api-reference"
      data-url="/openapi.json"
      data-configuration='{"theme":"default","hideDownloadButton":false}'
    ></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_VERSION}"></script>
  </body>
</html>
`;
