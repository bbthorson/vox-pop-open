import { nodePreset } from '../../vitest-config/node';

export default nodePreset({
    test: {
        include: ['**/*.test.ts'],
    },
});
