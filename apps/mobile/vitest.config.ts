import path from 'node:path';
import { nodePreset } from '../../vitest-config/node';
import { sharedExclude } from '../../vitest-config/aliases';

export default nodePreset({
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    test: {
        include: ['**/*.test.{ts,tsx,mjs}'],
        exclude: [...sharedExclude, 'android/**', 'ios/**', '.expo/**'],
    },
});
