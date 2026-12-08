import { defineConfig } from 'vitest/config';

/**
 * Every workspace suite, as one vitest run.
 *
 * `npm test` used to be `npm run test --workspaces`: eleven sequential vitest
 * processes, each paying its own startup, each printing its own report, with
 * no way to run "everything my change touches" across workspace lines. As
 * projects they share one worker pool, one report and `--changed`.
 *
 * Each workspace keeps its own `vitest.config.*` and its own `test` script, so
 * `npm run test -w @vox-pop/api` works exactly as before; this file only lists
 * them. Project names come from each workspace's package.json `name`, so
 * `npx vitest run --project @vox-pop/api` selects one from the root.
 *
 * Not here: `packages/design-tokens` and `eslint-rules`, which use `node --test`
 * (see the root `test` script).
 */
export default defineConfig({
    test: {
        // Under `pool: 'vmThreads'` + V8 `--coverage`, Vitest sets `isolate: false`
        // and @vitest/coverage-v8 skips `Profiler.stopPreciseCoverage()` while a
        // worker stays alive, causing O(N^2) `takePreciseCoverage` overhead and memory
        // growth if workers stay up to the default 50% RAM ceiling. `180Mb`
        // recycles VM workers periodically during full-repo runs.
        vmMemoryLimit: '180Mb',
        projects: [
            'apps/*/vitest.config.{ts,mts}',
            // apps/mobile's screen tests need jsdom, so they are a second project.
            'apps/mobile/vitest.screens.config.ts',
            'packages/*/vitest.config.ts',
        ],

        /**
         * Coverage is a run-level option in vitest — it is not read from a
         * project config — so it is set here, once, for the whole tree.
         *
         * Report-only, deliberately: there are no thresholds. The point is to
         * make gaps visible (CI posts a per-workspace table to the run summary),
         * not to gate merges on a number that rewards testing getters. Run it
         * locally with `npx vitest run --coverage`; the HTML report lands in
         * `coverage/`.
         *
         * `include` is source, not tests: every workspace's code, minus build
         * output, generated files and the test scaffolding itself.
         */
        coverage: {
            provider: 'v8',
            reporter: ['text-summary', 'json-summary', 'html', 'lcov'],
            reportsDirectory: './coverage',
            include: ['apps/*/src/**/*.{ts,tsx}', 'apps/mobile/app/**/*.{ts,tsx}', 'packages/*/**/*.{ts,tsx}'],
            exclude: [
                '**/node_modules/**',
                '**/dist/**',
                '**/.next/**',
                '**/*.test.*',
                '**/*.spec.*',
                '**/*.d.ts',
                '**/test/**',
                '**/testing/**',
                '**/*.generated.ts',
                '**/vitest.config.*',
            ],
        },
    },
});
