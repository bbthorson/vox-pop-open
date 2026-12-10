import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';

// Optional per-developer overrides (e.g. E2E_MASTER_ACCOUNT_UID).
dotenv.config({ path: '.env.local' });

/**
 * Browser end-to-end tests for apps/web.
 *
 * ## The stack the specs need
 *
 * apps/web is a pure HTTP client of the BFF, and every spec signs in through
 * `/api/auth/dev-login` or `/api/auth/e2e-login`, which call the BFF's
 * `/api/v1/system/dev/*` routes. So the web dev server alone is not enough:
 * this starts the BFF too, on a freshly seeded PGlite database, with the
 * Antiphony stub — the same wiring as `npm run dev:stack`, minus the pieces no
 * spec touches (apps/public, telephony, package watchers).
 *
 * The database lives at `apps/vox-pop-api/.pglite/e2e` (a `pglite://` path
 * resolves against the BFF workspace, which is where `npm -w` runs it),
 * separate from `dev:stack`'s `.pglite/dev`, and is wiped before each start so
 * a run never depends on what the last one left behind.
 *
 * The workspace packages must be built first (`npm run build:packages`, which
 * `npm run test:e2e` does via its pre-hook).
 *
 * Locally an already-running `dev:stack` is reused instead
 * (`reuseExistingServer`); in CI both servers are always started fresh.
 */

const REPO_ROOT = '../..';
const E2E_DB = 'pglite://./.pglite/e2e';

// Mirrors the BFF env in the root `dev:stack` script (keep the two in step),
// plus the e2e-only rate-limit opt-out at the end.
const BFF_ENV = {
    PORT: '8091',
    VOXPOP_LOCAL_DEV: 'true',
    VOXPOP_ANTIPHONY_STUB: 'true',
    DATABASE_URL: E2E_DB,
    // apps/web's secret, the one value this e2e stack presents (the web server
    // reads the same from .env.development).
    SYSTEM_AUTH_TOKEN_WEB: 'local-dev-system-secret-web-12345678',
    ADMIN_DIDS: 'did:plc:devadmin00000000000000000',
    ALLOWED_ORIGINS: 'http://localhost:3000',
    LOG_LEVEL: 'warn',
    // Every request here comes from loopback, which the limiter will not key
    // on, so the whole suite shares one bucket and trips `read` (60/min) within
    // a run. Honoured only alongside VOXPOP_LOCAL_DEV — see
    // `isRateLimitDisabledForLocalStack()` in apps/vox-pop-api/src/lib/runtime-env.ts.
    VOXPOP_DISABLE_RATE_LIMIT: 'true',
};

export default defineConfig({
    testDir: './e2e',
    // Compiles each route once before the specs run — see e2e/global-setup.ts.
    globalSetup: './e2e/global-setup.ts',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    // One retry in CI, with a trace, so a genuine flake shows up as "flaky" in
    // the report rather than as red — and is still visible.
    retries: process.env.CI ? 1 : 0,
    // The dev servers compile routes on first hit; two workers keeps a cold CI
    // runner from timing out on that rather than on anything real.
    workers: process.env.CI ? 2 : undefined,
    timeout: 60_000,
    expect: { timeout: 15_000 },
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
    use: {
        baseURL: 'http://localhost:3000',
        trace: 'retain-on-failure',
    },

    // Chromium only. The suite checks app behaviour (auth redirects, layout
    // persistence, navigation), not rendering differences between engines, and
    // five browser projects quintupled the run for no added signal.
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],

    webServer: [
        {
            name: 'bff',
            cwd: REPO_ROOT,
            command:
                'rm -rf apps/vox-pop-api/.pglite/e2e && npm run seed:dev -w @vox-pop/api && npm run dev -w @vox-pop/api',
            url: 'http://localhost:8091/health',
            env: BFF_ENV,
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            stdout: 'pipe',
        },
        {
            name: 'web',
            cwd: REPO_ROOT,
            command: 'npm run dev -w @vox-pop/web',
            url: 'http://localhost:3000/login',
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            // `next dev` forwards every browser console error to its stderr,
            // which buried the test results under service-worker noise. A web
            // server that fails to boot still fails loudly, as a timeout on
            // `url` above; run `npm run dev -w @vox-pop/web` to see why.
            stderr: 'ignore',
        },
    ],
});
