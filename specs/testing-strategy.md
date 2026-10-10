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

**Important:** Run vitest through the workspace target, or run all workspace tests from root:
```bash
# Run all workspace test suites
npm run test

# Run tests in specific workspaces
npm run test -w @vox-pop/web
npm run test -w @vox-pop/api
npm run test -w @vox-pop/bff-client

# Run a specific test file
npm run test -w @vox-pop/web -- src/hooks/use-audio-playback.test.tsx
```

## Test Coverage Areas

| Area | Location | Coverage |
|------|----------|----------|
| API Routes (BFF) | `apps/vox-pop-api/src/adapters/inbound/rest/**/*.test.ts` | All BFF v1 endpoints (auth, posts, people, orgs, etc.) |
| Services / Adapters | `apps/vox-pop-api/src/adapters/outbound/**/*.test.ts` | Postgres and outbound adapter layers |
| Web Components | `apps/web/src/components/**/*.test.tsx` | UI primitives, player widgets, login widgets, dashboard components |
| Hooks | `apps/web/src/hooks/*.test.ts` | Frontend custom hook logic |
| E2E | `apps/web/e2e/*.spec.ts` | End-to-end auth, dashboard protection, layout, and performance |

## CI/CD
All in `.github/workflows/ci.yml`, on every push and pull request:
-   **Linting**: `npm run lint` (which includes `npm run lint:docs`).
-   **Type Checking**: `npm run typecheck` ensures monorepo type safety across all workspaces.
-   **Tests**: `npm run test`, plus the generated-file checks (`openapi:check -w @vox-pop/api`, `theme:check -w @vox-pop/mobile`).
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
- The dev login routes live at `/api/auth/dev-login` and `/api/auth/e2e-login` on **apps/web**. They call the BFF's `POST /api/v1/system/dev/users`, which is active when `VOXPOP_USE_EMULATOR=true`.
