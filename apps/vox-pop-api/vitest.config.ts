import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // Pins the Firebase/Postgres binding selection so an exported
        // DATABASE_URL in the developer's shell cannot change what the suite
        // tests. See the file.
        setupFiles: ['./vitest.setup.ts'],
    },
    resolve: {
        alias: {
            // Mirror tsconfig paths so vitest resolves workspace imports the
            // same way tsx does at runtime.
            'shared': new URL('../../packages/shared', import.meta.url).pathname,
            '@vox-pop/hosted': new URL('../../packages/hosted', import.meta.url).pathname,
        },
    },
});
