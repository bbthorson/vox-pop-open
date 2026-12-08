import { afterAll, afterEach, vi } from 'vitest';

/**
 * Isolate `process.env` across test files under `pool: 'vmThreads'`.
 *
 * `vmThreads` isolates modules, mocks, timers, and realm globals per file via
 * `node:vm`, **except `process.env` is shared across VM contexts on the worker
 * thread**. Meanwhile Vitest's `unstubEnvs: true` runs before each test
 * (`onBeforeTryTask`), so `vi.stubEnv(...)` in the final test of a file — or
 * top-level `process.env.X = …` before dynamic `import()` — would leak into the
 * next test file's module-evaluation phase on the same worker thread.
 *
 * This setup file runs at the start of every file's VM context:
 *   1. Snapshots `process.env` before the file's top-level code runs.
 *   2. Calls `vi.unstubAllEnvs()` / `vi.unstubAllGlobals()` in `afterEach` so
 *      even the last test unstubs before its VM context ends.
 *   3. Restores `process.env` in-place in `afterAll` (mutating rather than
 *      reassigning `process.env`, since `vitest` and `prefer-vi-stub` rely on
 *      the original object reference).
 */
const baselineEnv: Record<string, string | undefined> = { ...process.env };

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

afterAll(() => {
    for (const key of Object.keys(process.env)) {
        if (!(key in baselineEnv)) {
            delete process.env[key];
        }
    }
    for (const [key, value] of Object.entries(baselineEnv)) {
        if (value === undefined) {
            delete process.env[key];
        } else if (process.env[key] !== value) {
            process.env[key] = value;
        }
    }
});
