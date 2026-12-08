import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type ViteUserConfig } from 'vitest/config';
import { workspaceAliases } from './aliases';
import { sharedTestDefaults } from './defaults';

/** Runs first in every file's VM context to isolate `process.env` under `vmThreads`. */
const envIsolationSetup = path.join(path.dirname(fileURLToPath(import.meta.url)), 'env-isolation.ts');

/**
 * Vitest baseline for the Node/Worker-side workspaces — the Hono BFF, the
 * telephony worker, and the framework-free packages.
 *
 * Kept separate from `react.ts` rather than switched on an option, because that
 * file imports `@vitejs/plugin-react` at module scope. A single shared preset
 * would drag that import into workspaces that do not depend on it (and should
 * not have to).
 *
 * Everything here was already true of every consumer; only the spelling varied.
 * Pass `overrides` for what is genuinely local — an app's `setupFiles`, an
 * `include` narrowed to `src/`.
 */
export function nodePreset(overrides: ViteUserConfig = {}): ViteUserConfig {
    const { test: testOverrides, resolve: resolveOverrides, ...rest } = overrides;
    const { setupFiles = [], ...testRest } = testOverrides ?? {};

    return defineConfig({
        ...rest,
        resolve: {
            ...resolveOverrides,
            alias: { ...workspaceAliases, ...(resolveOverrides?.alias as object) },
        },
        test: {
            ...sharedTestDefaults,
            environment: 'node',
            ...testRest,
            setupFiles: [envIsolationSetup, ...(Array.isArray(setupFiles) ? setupFiles : [setupFiles])],
        },
    });
}
