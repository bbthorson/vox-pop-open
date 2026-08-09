import { defineConfig, configDefaults } from 'vitest/config';
import path from 'node:path';

/**
 * Vitest for `@vox-pop/mobile`.
 *
 * **Scope: pure modules only.** Not jest-expo — every other workspace here uses
 * vitest and root `npm test` is `--workspaces --if-present`, so this suite joins
 * CI with no workflow change. The honest tradeoff is that vitest cannot render
 * React Native components without a `react-native` transform, so anything that
 * imports `react-native`, `expo-*`, or `@op-engineering/op-sqlite` is out of
 * reach here. Component and screen tests need `@testing-library/react-native`
 * plus a preset — a deliberate second runner, not something to bolt on.
 *
 * What that leaves is still the code most worth testing: the envelope unwrapper,
 * the formatters, the theme generator's colour math, and later the reply cache,
 * the feed cache-key builder, and the outbox/sync dispatch against mocks.
 */
export default defineConfig({
    resolve: {
        alias: {
            // Mirrors tsconfig.json's `paths`. Vitest does not read tsconfig
            // paths, so without this every `@/lib/...` import in a test fails to
            // resolve — including the ones the modules under test use.
            '@': path.resolve(__dirname, './src'),
            shared: path.resolve(__dirname, '../../packages/shared'),
            // `@vox-pop/shared` resolves through node_modules to the package's
            // `exports` map, which points at `dist/` — built output that is
            // stale the moment a schema changes and absent on a clean checkout.
            // Aliasing to source keeps the suite testing the same files
            // typecheck and Metro see.
            '@vox-pop/shared': path.resolve(__dirname, '../../packages/shared'),
        },
    },
    test: {
        // `globals: true` matches every other workspace's suite, so tests copied
        // over from apps/web keep working without adding vitest imports.
        globals: true,
        // Pure modules only — no DOM to emulate, and React Native is not jsdom.
        environment: 'node',
        include: ['**/*.test.{ts,tsx,mjs}'],
        // `android/` and `ios/` are CNG prebuild output and carry vendored JS.
        // Spread the defaults rather than replacing them — a bare `exclude`
        // clobbers vitest's built-ins (node_modules, .git, cache dirs).
        exclude: [...configDefaults.exclude, 'android/**', 'ios/**', '.expo/**'],
    },
});
