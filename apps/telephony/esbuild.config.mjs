import { build } from 'esbuild';

/**
 * esbuild production bundle for the telephony service.
 *
 * Mirrors apps/core-api's setup (same rationale — Node ESM doesn't honor
 * tsconfig path aliases at runtime, so bundling inlines `shared/*` source
 * into a single dist/index.js).
 *
 * Externals:
 *   - Node built-ins (auto-external with `platform: 'node'`)
 *   - `pino` — imports platform-specific worker scripts via `require()`
 *     which don't bundle cleanly.
 *
 * Telephony does NOT bundle Firebase Admin (it has no Firestore access —
 * the data layer is reached via HTTP to core-api) and does NOT bundle the
 * Twilio Node SDK if we add it later (Twilio's SDK is light enough but
 * has its own native quirks; keeping it external is safer).
 *
 * Source maps on so Cloud Logging stack traces point at the original TS.
 */

await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: 'dist/index.js',
    external: ['pino', 'pino-pretty'],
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
