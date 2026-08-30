import { reactPreset } from '../../vitest-config/react';

export default reactPreset({
    test: {
        setupFiles: './test/setup.ts',
    },
});
