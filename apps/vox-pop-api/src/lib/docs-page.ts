/**
 * The HTML shell for the API reference served at `GET /docs`.
 *
 * ── Why a CDN shell rather than `@scalar/hono-api-reference` ────────
 * The BFF ships as a SINGLE esbuild bundle (`dist/index.js`) into a Cloud Run
 * image — see `esbuild.config.mjs`, which externalizes only firebase-admin and
 * pino and bundles everything else. The Hono integration package embeds the
 * entire Scalar UI, so adopting it would bake a multi-megabyte documentation
 * viewer into the runtime image of an API service, paid for on every cold start
 * by every request that is not a human reading docs.
 *
 * This shell is ~20 lines, adds no dependency, and renders the exact same
 * reference. If the CDN dependency ever becomes a problem (an air-gapped
 * environment, or a policy against third-party script origins), swapping to the
 * bundled package is a one-file change with no route or contract impact.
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
