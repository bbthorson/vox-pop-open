import { nodePreset } from '../../vitest-config/node';

export default nodePreset({
    test: {
        include: ['src/**/*.test.ts'],
        setupFiles: ['./vitest.setup.ts'],
        // Builds the migrated PGlite snapshot `createPgHarness()` loads.
        globalSetup: ['./src/adapters/outbound/postgres/testing/global-setup.ts'],
    },
});
