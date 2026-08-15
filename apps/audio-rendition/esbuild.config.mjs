import { build } from 'esbuild';

/**
 * esbuild production bundle. Mirrors apps/telephony's setup.
 *
 * Externals:
 *   - Node built-ins (auto-external with `platform: 'node'`)
 *   - `pino` — imports platform-specific worker scripts via `require()` which
 *     don't bundle cleanly.
 *   - `@google-cloud/storage` — a large library with dynamic requires and its
 *     own auth plumbing. Bundling it buys nothing here (the image carries
 *     node_modules anyway) and reliably breaks its credential discovery.
 *
 * This service imports NOTHING from `packages/` — no `@vox-pop/shared`, no
 * tsconfig path aliases — which is why there is no `paths` block in
 * tsconfig.json and no alias list here. That is a property worth preserving:
 * it is what lets the container build without the rest of the monorepo mattering
 * and keeps this deployable genuinely standalone, which is the whole point of
 * it being the one service left on GCP.
 */
await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: 'dist/index.js',
    external: ['pino', 'pino-pretty', '@google-cloud/storage'],
    tsconfig: 'tsconfig.json',
    sourcemap: true,
    minify: false,
    logLevel: 'info',
    // ESM bundles need to hint to Node that __filename/__dirname don't exist.
    // The createRequire shim lets bundled CJS deps' `require()` calls work.
    banner: {
        js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
    },
});

console.log('[esbuild] dist/index.js built');
