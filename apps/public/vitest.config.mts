import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
    plugins: [react()],
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/test/setup.ts',
        exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
        alias: {
            '@': path.resolve(__dirname, './src'),
            // Resolve the source-consumed packages to their TS source so tests
            // don't depend on a freshly built dist. Mirrors apps/web.
            '@vox-pop/ui': path.resolve(__dirname, '../../packages/ui/src'),
            '@antiphony/shared': path.resolve(__dirname, '../../packages/shared'),
            'shared': path.resolve(__dirname, '../../packages/shared'),
        },
    },
});
