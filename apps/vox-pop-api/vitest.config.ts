import { nodePreset } from '../../vitest-config/node';

export default nodePreset({
    test: {
        include: ['src/**/*.test.ts'],
        setupFiles: ['./vitest.setup.ts'],
    },
});
