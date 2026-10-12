---
status: active
last_validated: 2026-10-09
---

# Testing Strategy

## Overview
Our testing strategy ensures critical user flows work reliably while maintaining a fast development loop. We use a combination of automated unit/integration tests with in-memory PGlite Postgres engines, end-to-end browser tests via Playwright, and manual verification with `npm run dev:stack`.

## Levels of Testing

### 1. Local Stack & Manual Verification
This is our primary method for testing complex interactive flows like Authentication, Onboarding, and Reply Inbox management.
-   **Tools**: In-process PGlite database, Next.js dashboard, Astro public surface, Hono BFF gateway.
-   **Command**: `npm run dev:stack` (starts migrations, seed data, the BFF on port 8091, the telephony Worker on port 8092, web dashboard on port 3000, and public capture surface on port 3002).
-   **Key Flows**:
    -   **AT Protocol / Bluesky OAuth**: Verified using handle login or dev bypass.
    -   **Onboarding**: Verified by completing profile setup for a fresh test user.
    -   **Phone Verification & OTP**: Verified in dev via the bypass code `123456` (accepted only in a dev environment, never merely because Twilio config is absent).

### 2. Unit Tests
Used for testing utility functions, hooks, schemas, and isolated domain logic.
-   **Tools**: Vitest.
-   **Command**: `npm run test`
-   **Scope**:
    -   Utility functions.
    -   Zod schemas in the `@vox-pop/shared` workspace (records/views/audio), plus `@vox-pop/hosted` domain services.
    -   Custom React hooks and components.

### 3. Integration Tests
Used for testing BFF API routes, outbound adapters, and backend logic.
-   **Tools**: Vitest with isolated in-memory PGlite Postgres instances.
-   **Scope**:
    -   BFF API Routes (`apps/vox-pop-api/src/adapters/inbound/rest/**/*.test.ts`).
    -   Outbound adapters and repository drivers (`apps/vox-pop-api/src/adapters/outbound/**/*.test.ts`).

## Running Tests

Every workspace's vitest suite is a **project** of the root `vitest.config.ts`,
so `npm run test` is one vitest run across the monorepo (plus the `node --test`
suites in `eslint-rules/` and `packages/design-tokens`).
`scripts/check-test-workspaces.mjs` runs first and fails if a workspace's
`test` script would not be covered. Each workspace keeps its own config and
`test` script, so per-workspace runs work as before:
```bash
# Run all workspace test suites
npm run test

# Only the suites a change touches, across workspace lines
npx vitest run --changed

# One project from the root
npx vitest run --project @vox-pop/api

# Run tests in specific workspaces
npm run test -w @vox-pop/web
npm run test -w @vox-pop/api
npm run test -w @vox-pop/bff-client

# Run a specific test file
npm run test -w @vox-pop/web -- src/hooks/use-audio-playback.test.tsx
```

## Coverage numbers

Coverage is configured once, in the root `vitest.config.ts` (it is a run-level
option, so project configs cannot set it). CI runs the suite with `--coverage`
and `scripts/coverage-summary.mjs` posts a per-workspace line/branch table to
the run's summary page. It is **report-only** — no thresholds — so it shows
where the gaps are without gating merges on a number. Locally:

```bash
npx vitest run --coverage        # HTML report in coverage/index.html
node scripts/coverage-summary.mjs
```

## Test Coverage Areas

| Area | Location | Coverage |
|------|----------|----------|
| API Routes (BFF) | `apps/vox-pop-api/src/adapters/inbound/rest/**/*.test.ts` | All BFF v1 endpoints (auth, posts, people, orgs, etc.) |
| Services / Adapters | `apps/vox-pop-api/src/adapters/outbound/**/*.test.ts` | Postgres and outbound adapter layers |
| Web Components | `apps/web/src/components/**/*.test.tsx` | UI primitives, player widgets, login widgets, dashboard components |
| Hooks | `apps/web/src/hooks/*.test.ts` | Frontend custom hook logic |
| E2E | `apps/web/e2e/*.spec.ts` | End-to-end auth, dashboard protection, layout, and performance |

## Browser end-to-end tests (Playwright)

```bash
npm run test:e2e -w @vox-pop/web
```

`apps/web/playwright.config.ts` starts everything the specs need: the BFF on a
freshly seeded PGlite database (`.pglite/e2e` under the BFF workspace, gitignored, wiped each run)
with the Antiphony stub, and the web dev server. A running `dev:stack` is
reused locally instead. Chromium only. `e2e/global-setup.ts` requests each
route once before the specs run, because `next dev` compiles on first hit and a
click during that compile is lost.

The BFF runs with `VOXPOP_DISABLE_RATE_LIMIT=true`, which `rateLimit()` honours
only alongside `VOXPOP_LOCAL_DEV`: locally every request is loopback, so the
whole suite would share one `read` bucket and start getting 429s mid-run.
`dev:stack` does not set it.

Specs sign in with `page.request.post('/api/auth/dev-login')` (or `e2e-login`
for a named uid) and fail, never skip, when that route is missing.

CI runs the suite in the `e2e` job of `ci.yml`. It is **not** a required check.

## CI/CD
All in `.github/workflows/ci.yml`, on every push and pull request:
-   **Linting**: `npm run lint` (which includes `npm run lint:docs`).
-   **Type Checking**: `npm run typecheck` ensures monorepo type safety across all workspaces.
-   **Tests**: `npm run test -- --coverage`, plus the generated-file checks (`openapi:check -w @vox-pop/api`, `theme:check -w @vox-pop/mobile`).
-   **E2E**: the `e2e` job runs `npm run test:e2e -w @vox-pop/web` (not required; see above).
-   **Build**: the `build` job builds the BFF Worker bundle (`build:cf -w @vox-pop/api`); the `Build <app> for Cloudflare (mirrors Workers Builds)` jobs do a scoped `npm ci` plus `build:cf` and a `wrangler deploy --dry-run` for web, public and embed. Root `npm run build` builds only one workspace and is not what CI relies on.

## Local Stack Testing (Dashboard UI)

**Local dev ports:** the inbox/dashboard (`apps/web`) runs on `http://localhost:3000`; the public capture surface (`apps/public`) runs on `http://localhost:3002`; the Hono BFF (`apps/vox-pop-api`) runs on `http://localhost:8091`.

To test the dashboard with real data:

1. **Start the dev stack**:
   ```bash
   npm run dev:stack
   ```
   This automatically migrates the local PGlite database, seeds fixtures, and starts the services.

2. **Log in as the test user**:
   ```bash
   curl -X POST http://localhost:3000/api/auth/dev-login
   ```
   This creates a session for `devtester` (uid: `dev-test-user-001`, tier `free`).
   Post `{"as":"pro"}` to land on `dev-pro-user-001` instead (`creator_pro` fixture) to test gated features.

3. **Re-seeding data**:
   `npm run seed:dev -w @vox-pop/api` is idempotent and re-applies seed fixtures and migrations if needed.

4. **Browse the dashboard** at `http://localhost:3000/?tab=prompts`.

**Key routes:**
- Inbox (replies): `/` (the default tab)
- Prompts: `/?tab=prompts` (`/prompts` redirects there)
- Relationships (CRM): `/?tab=relationships` (`/people` and `/relationships` redirect there)
- Legacy `/dashboard` and `/dashboard/*` redirect to `/` and `/*`

**Notes:**
- The dev login routes live at `/api/auth/dev-login` and `/api/auth/e2e-login` on **apps/web**. They call the BFF's `POST /api/v1/system/dev/users`, which is active when `VOXPOP_LOCAL_DEV=true`.
