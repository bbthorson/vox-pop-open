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
            // freshly built dist. Mirrors how @vox-pop/shared is aliased.
            '@vox-pop/ui': path.resolve(__dirname, '../../packages/ui/src'),
            '@vox-pop/shared': path.resolve(__dirname, '../../packages/shared'),
            'shared': path.resolve(__dirname, '../../packages/shared'),
            // Same reason as the two above: resolve to source rather than
            // relying on the workspace symlink in the repo-root node_modules.
            // That symlink is keyed to a single checkout, so without this a git
            // worktree resolves a *different* copy of the package than the one
            // its own tests are editing.
            '@vox-pop/bff-client': path.resolve(__dirname, '../../packages/bff-client'),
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
