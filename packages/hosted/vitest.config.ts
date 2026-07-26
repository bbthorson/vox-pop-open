import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['**/*.test.ts'],
        exclude: ['node_modules/**', 'dist/**'],
    },
    resolve: {
        alias: {
            // Mirror the tsconfig `paths` mapping so vitest resolves `shared/*`
            // imports the same way `tsc` does. (App-layer services moved here
            // from @antiphony/core in Stream 4 Phase A2 — see specs/archive/vox-pop-bff.md.)
            'shared': new URL('../shared', import.meta.url).pathname,
        },
    },
});
