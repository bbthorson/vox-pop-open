import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
    resolve: {
        alias: {
            // Mirror tsconfig paths so vitest resolves workspace imports
            // the same way tsx does at runtime. Telephony intentionally
            // does NOT alias `@antiphony/core` — it never imports core
            // directly. The data layer is reached via HTTP to core-api.
            'shared': new URL('../../packages/shared', import.meta.url).pathname,
        },
    },
});
