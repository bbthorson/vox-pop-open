import { defineConfig, type ViteUserConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { sharedExclude, workspaceAliases } from './aliases';

/**
 * Vitest baseline for the workspaces that render React into jsdom — apps/web,
 * apps/public, and the UI/auth packages.
 *
 * See `node.ts` for why the two presets are separate files rather than one
 * preset with a flag.
 *
 * Aliases go under `resolve.alias`, which is where six of the seven consumers
 * already had them. apps/web was the odd one out, putting them under
 * `test.alias`; both work, but having two spellings meant neither was obviously
 * the convention.
 */
export function reactPreset(overrides: ViteUserConfig = {}): ViteUserConfig {
    const { test: testOverrides, resolve: resolveOverrides, plugins = [], ...rest } = overrides;

    return defineConfig({
        ...rest,
        plugins: [react(), ...plugins],
        resolve: {
            ...resolveOverrides,
            alias: { ...workspaceAliases, ...(resolveOverrides?.alias as object) },
        },
        test: {
            globals: true,
            environment: 'jsdom',
            exclude: sharedExclude,
            ...testOverrides,
        },
    });
}
