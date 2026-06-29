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
    define: {
        'process.env.COMMIT_SHA': JSON.stringify(process.env.COMMIT_SHA ?? 'dev'),
        'process.env.BUILD_TIME': JSON.stringify(new Date().toISOString()),
    },
    banner: {
        js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
    },
});

console.log('[esbuild] dist/index.js built');
