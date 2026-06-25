import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            // Mirror how apps/web resolves the cross-package source aliases so the
            // moved tests run against package source, not a built dist.
            'shared': path.resolve(__dirname, '../shared'),
            '@antiphony/core': path.resolve(__dirname, '../core'),
            // `server-only` is a build-time marker (throws if pulled into a client
            // bundle). Under vitest there is no RSC boundary — stub it to empty.
            'server-only': path.resolve(__dirname, './test/empty.ts'),
        },
    },
    test: {
        environment: 'jsdom',
        globals: true,
        exclude: ['**/node_modules/**', '**/dist/**'],
        env: {
            // session-verifier reads project id at module load in some paths.
            GCLOUD_PROJECT: 'vox-pop-simple',
        },
    },
});
