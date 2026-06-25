import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            // Self-reference: moved files import each other via the package name.
            '@vox-pop/web-auth': path.resolve(__dirname, '.'),
            // Cross-package source aliases (mirror apps/web vitest) so tests run
            // against package source, not a built dist.
            '@vox-pop/web-api': path.resolve(__dirname, '../web-api'),
            '@antiphony/core': path.resolve(__dirname, '../core'),
            '@vox-pop/ui': path.resolve(__dirname, '../ui/src'),
            'shared': path.resolve(__dirname, '../shared'),
        },
    },
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './test/setup.ts',
        exclude: ['**/node_modules/**', '**/dist/**'],
    },
});
