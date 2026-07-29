/**
 * Write the OpenAPI document to `openapi.json` at the workspace root.
 *
 * The spec is served live at `GET /openapi.json`, but the committed snapshot is
 * what makes it *reviewable*: a contract change shows up as a diff in a PR
 * instead of only as different bytes on a running service. Regenerate with:
 *
 *     npm run openapi -w @vox-pop/api
 *
 * Only app-facing routes appear. The `/api/v1/system/*` callbacks are plain
 * Hono routers, so they contribute nothing here by construction — see
 * `docs/system-api.md`, which documents them separately.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { app, OPENAPI_INFO } from '../src/app.js';

const outPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'openapi.json');

// `getOpenAPI31Document` isn't on the exported OpenAPIHono type in
// @hono/zod-openapi 0.19.x, though it exists at runtime and in the .d.ts
// internals — hence the narrow cast rather than `any` on the whole app.
const instance = app() as unknown as {
    getOpenAPI31Document: (config: typeof OPENAPI_INFO) => Record<string, unknown>;
};

const doc = instance.getOpenAPI31Document(OPENAPI_INFO);
writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');

const paths = Object.keys((doc.paths as Record<string, unknown>) ?? {});
const operations = paths.reduce(
    (n, p) => n + Object.keys((doc.paths as Record<string, object>)[p]).length,
    0,
);
console.log(`Wrote ${outPath}`);
console.log(`  ${paths.length} paths, ${operations} operations`);
