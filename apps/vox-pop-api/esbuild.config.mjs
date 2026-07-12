import { build } from 'esbuild';

/**
 * esbuild production bundle for the Vox Pop BFF (`@vox-pop/api`). Mirrors
 * `apps/relationships/esbuild.config.mjs` — source imports `@vox-pop/hosted/*`
 * and `shared/*` via tsconfig path aliases that Node's ESM resolver doesn't
 * honor at runtime, so we bundle workspace source into a single `dist/index.js`.
 *
 * Externals:
 *   - Node built-ins — auto-external with `platform: 'node'`.
 *   - `firebase-admin` — native transitive deps esbuild can't flatten; App
 *     Hosting runs `npm install` so it's present at runtime. (Added once the
 *     first route family lands in A3.)
 *   - `pino` / `pino-pretty` — platform-specific worker scripts loaded via
 *     `require()` that don't bundle cleanly.
 *
 * Everything else (Hono, @hono/node-server, zod, @vox-pop/hosted,
 * @antiphony/shared) bundles.
 */

await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: 'dist/index.js',
    external: ['firebase-admin', 'pino', 'pino-pretty'],
    tsconfig: 'tsconfig.json',
    sourcemap: true,
    minify: false,
    logLevel: 'info',
    // NO `define` for COMMIT_SHA / BUILD_TIME. esbuild's `define` is a TEXTUAL
    // substitution performed at build time, so defining them here compiled
    // `process.env.COMMIT_SHA` in app.ts down to the literal "dev" — the bundle
    // is built inside Cloud Build, which knows nothing about the git sha. That
    // left no `process.env` lookup at runtime for Cloud Run's env vars to
    // override, so /health reported `"sha":"dev"` no matter what was deployed,
    // and the BFF silently drifted four merged PRs behind master with nothing
    // to reveal it. Both values are deploy-time metadata, not build constants:
    // they now come from the real environment (set by .github/workflows/
    // deploy-bff.yml), and app.ts's `?? 'dev'` fallback still covers local dev.
    banner: {
        js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
    },
});

console.log('[esbuild] dist/index.js built');
