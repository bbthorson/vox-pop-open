import { defineConfig, devices } from '@playwright/test';

/**
 * Browser end-to-end tests for apps/embed — the chrome-less prompt widget a
 * creator's site puts in an `<iframe>`.
 *
 * ## What is real and what is stubbed
 *
 * Real: the embed SPA (Vite dev server), the BFF it reads and uploads to, and a
 * cross-origin iframe around it. The specs build the iframe the way the
 * published snippet does (apps/public/src/pages/developers/embed.astro), so
 * sizing, the `allow` attribute and cross-origin top-frame navigation all
 * behave as they do on a creator's page.
 *
 * Stubbed, with `page.route`, so nothing else needs to run: the creator's page
 * itself (`HOST_ORIGIN` in e2e/fixtures.ts) and the apps/public page a reply
 * hands off to (`VITE_HOST_APP_BASE_URL` below). The spec asserts the handoff
 * URL; what apps/public does with it is apps/public's suite.
 *
 * ## The stack
 *
 * The BFF runs on a freshly seeded PGlite database with the Antiphony stub —
 * the same wiring as `npm run dev:stack` — at `apps/vox-pop-api/.pglite/e2e-embed`,
 * wiped before each start. The workspace packages must be built first
 * (`npm run test:e2e` does that via its pre-hook). Locally an already-running
 * BFF on :8091 is reused; it must list http://localhost:5173 in ALLOWED_ORIGINS,
 * which `dev:stack` does not, so a reused `dev:stack` BFF fails the CORS
 * preflight. Stop it, or let this config start its own.
 */

const REPO_ROOT = '../..';
const E2E_DB = 'pglite://./.pglite/e2e-embed';
const EMBED_PORT = 5173;

const BFF_ENV = {
    PORT: '8091',
    VOXPOP_LOCAL_DEV: 'true',
    VOXPOP_ANTIPHONY_STUB: 'true',
    DATABASE_URL: E2E_DB,
    // The embed calls the BFF cross-origin from the browser.
    ALLOWED_ORIGINS: `http://localhost:${EMBED_PORT}`,
    LOG_LEVEL: 'warn',
    // Every request here comes from loopback, so the whole suite shares one
    // rate-limit bucket, and `upload-pending` is rate-limited per IP. Honoured
    // only alongside VOXPOP_LOCAL_DEV — see `isRateLimitDisabledForLocalStack()`
    // in apps/vox-pop-api/src/lib/runtime-env.ts.
    VOXPOP_DISABLE_RATE_LIMIT: 'true',
};

export default defineConfig({
    testDir: './e2e',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    workers: process.env.CI ? 2 : undefined,
    timeout: 60_000,
    expect: { timeout: 15_000 },
    reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
    use: {
        trace: 'retain-on-failure',
    },

    // The iframe, not the window, is the constraint for this app, so the host
    // page is an ordinary desktop window and each spec sizes the frame.
    projects: [
        {
            name: 'chromium',
            use: {
                ...devices['Desktop Chrome'],
                permissions: ['microphone'],
                launchOptions: {
                    args: [
                        // A fake microphone, pre-granted, for the reply spec.
                        '--use-fake-ui-for-media-stream',
                        '--use-fake-device-for-media-stream',
                        // Chromium's Local Network Access check treats the
                        // `page.route`-fulfilled host page as public and blocks
                        // it from framing localhost. In production both sides
                        // are public origins and the check never applies.
                        '--disable-features=LocalNetworkAccessChecks',
                    ],
                },
            },
        },
    ],

    webServer: [
        {
            name: 'bff',
            cwd: REPO_ROOT,
            command:
                'rm -rf apps/vox-pop-api/.pglite/e2e-embed && npm run seed:dev -w @vox-pop/api && npm run dev -w @vox-pop/api',
            url: 'http://localhost:8091/health',
            env: BFF_ENV,
            reuseExistingServer: !process.env.CI,
            timeout: 180_000,
            stdout: 'pipe',
        },
        {
            name: 'embed',
            command: `npx vite --port ${EMBED_PORT} --strictPort`,
            url: `http://localhost:${EMBED_PORT}/`,
            env: {
                VITE_VOXPOP_API_BASE_URL: 'http://localhost:8091',
                // The apps/public origin a reply hands off to. Nothing listens
                // here: the reply spec intercepts the navigation.
                VITE_HOST_APP_BASE_URL: 'http://localhost:3002',
            },
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
    ],
});
