import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
    plugins: [react()],
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: './src/test/setup.ts',
        exclude: ['**/node_modules/**', '**/scripts/**', '**/dist/**', 'e2e/**', 'functions/**'],
        alias: {
            '@': path.resolve(__dirname, './src'),
            // Resolve @vox-pop/ui to its TS source so tests don't depend on a
            // freshly built dist. Mirrors how @antiphony/shared is aliased.
            '@vox-pop/ui': path.resolve(__dirname, '../../packages/ui/src'),
            '@antiphony/shared': path.resolve(__dirname, '../../packages/shared'),
            'shared': path.resolve(__dirname, '../../packages/shared'),
        },
        env: {
            // Required by ai.ts (VertexAI) at module load time
            GCLOUD_PROJECT: 'vox-pop-simple',
        },
        coverage: {
            provider: 'v8',
            reporter: ['text', 'lcov'],
            reportsDirectory: './coverage',
            include: ['src/app/api/**/*.ts', 'src/services/**/*.ts', 'src/lib/**/*.ts'],
            exclude: ['src/test/**', '**/*.test.*', '**/*.spec.*', '**/*.d.ts'],
        },
    },
});
