import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Test runner for `@vox-pop/brand-ui`.
 *
 * The package shipped without one, so the dot family — the most stateful code
 * in the repo's UI, and the surface where the same playback logic was written
 * three times — had nowhere to put a regression test. Everything here runs
 * against package source; there's no build step to keep in sync.
 */
export default defineConfig({
    plugins: [react()],
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: ['./src/test/setup.ts'],
        exclude: ['**/node_modules/**', '**/dist/**'],
    },
});
