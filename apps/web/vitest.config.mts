import path from 'path';
import { reactPreset } from '../../vitest-config/react';
import { sharedExclude } from '../../vitest-config/aliases';

export default reactPreset({
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    test: {
        setupFiles: './src/test/setup.ts',
        exclude: [...sharedExclude, '**/scripts/**', 'e2e/**', 'functions/**'],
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
