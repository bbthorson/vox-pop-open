import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
    // No `resolve.alias` block: this service imports nothing from `packages/`.
    // See esbuild.config.mjs for why that isolation is deliberate.
});
