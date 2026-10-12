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
    },
});
