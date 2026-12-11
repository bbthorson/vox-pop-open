import { defineConfig, devices } from '@playwright/test';

/**
 * Browser end-to-end tests for apps/public — the reply-capture surface
 * (`/@handle`, `/@handle/:promptId`).
 *
 * ## Why a phone, and why a browser at all
 *
 * The prompt page is pinned to one viewport (`h-dvh overflow-hidden` in
 * `PublicShell`) and has to fit two dots, a title and a footer inside it. Every
 * regression that matters here is a LAYOUT one — a footer that grew a line, a
 * title that pushed the Reply dot below the fold — and jsdom, which the Vitest
 * suite runs in, does no layout. So these specs run at a phone viewport, where
 * the page is tightest, and measure boxes.
 *
 * ## The stack the specs need
 *
 * apps/public is a pure HTTP client of the BFF: the prompt and profile pages
 * are server-rendered from `VOXPOP_API_BASE_URL`. So this starts the BFF too,
 * on a freshly seeded PGlite database with the Antiphony stub — the same wiring
 * as `npm run dev:stack`, minus web, telephony and the package watchers. The
 * seeded handle and prompt ids live in `e2e/fixtures.ts`.
 *
 * The database is `apps/vox-pop-api/.pglite/e2e-public`, separate from
 * `dev:stack`'s `.pglite/dev` and from apps/web's `.pglite/e2e` (the two e2e
 * suites can run on one machine), and is wiped before each start.
 *
 * The workspace packages must be built first (`npm run build:packages`, which
 * `npm run test:e2e` does via its pre-hook).
 *
 * Locally an already-running `dev:stack` is reused instead
 * (`reuseExistingServer`); in CI both servers are always started fresh.
 */

const REPO_ROOT = '../..';
const E2E_DB = 'pglite://./.pglite/e2e-public';

// Mirrors the BFF env in the root `dev:stack` script (keep the two in step),
// plus the e2e-only rate-limit opt-out at the end.
const BFF_ENV = {
    PORT: '8091',
    VOXPOP_LOCAL_DEV: 'true',
    VOXPOP_ANTIPHONY_STUB: 'true',
    DATABASE_URL: E2E_DB,
    // apps/public's secret (the public server reads the same from
    // .env.development).
    SYSTEM_AUTH_TOKEN_PUBLIC: 'local-dev-system-secret-public-12345678',
    ALLOWED_ORIGINS: 'http://localhost:3002',
    LOG_LEVEL: 'warn',
    // Every request here comes from loopback, so the whole suite shares one
    // rate-limit bucket. Honoured only alongside VOXPOP_LOCAL_DEV — see
    // `isRateLimitDisabledForLocalStack()` in apps/vox-pop-api/src/lib/runtime-env.ts.
    VOXPOP_DISABLE_RATE_LIMIT: 'true',
};

export default defineConfig({
    testDir: './e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    // `astro dev` compiles a page on first hit; two workers keeps a cold CI
    // runner from timing out on that rather than on anything real.
    workers: process.env.CI ? 2 : undefined,
    timeout: 60_000,
    expect: { timeout: 15_000 },
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
    use: {
        baseURL: 'http://localhost:3002',
        trace: 'retain-on-failure',
    },

    // Chromium at a phone size. `Pixel 7` is Chromium-native (the iPhone
    // presets ask for WebKit), and at 412×839 it is a typical, not a generous,
    // Android viewport. The specs check layout and behaviour on the viewport
    // that is tightest for this page, not rendering differences between engines.
    projects: [
        {
            name: 'phone',
            use: {
                ...devices['Pixel 7'],
                // The reply spec records a take: Chromium's fake device stands
                // in for a microphone, and the permission is pre-granted so no
                // prompt blocks it.
                permissions: ['microphone'],
                launchOptions: {
                    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
                },
            },
        },
    ],

    webServer: [
        {
            name: 'bff',
            cwd: REPO_ROOT,
            command:
                'rm -rf apps/vox-pop-api/.pglite/e2e-public && npm run seed:dev -w @vox-pop/api && npm run dev -w @vox-pop/api',
            url: 'http://localhost:8091/health',
            env: BFF_ENV,
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            stdout: 'pipe',
        },
        {
            name: 'public',
            cwd: REPO_ROOT,
            command: 'npm run dev -w @vox-pop/public',
            url: 'http://localhost:3002/',
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
        },
    ],
});
