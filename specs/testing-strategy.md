---
status: active
last_validated: 2026-12-11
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

## Writing a test

These conventions hold in every workspace. The vitest presets enforce most of
them, the lint block in `eslint-config/base.mjs` enforces the rest, and
`npm run lint` fails on a violation.

**Where it goes.** Next to the code, as `foo.test.ts` (or `.tsx`). There are no
`__tests__/` folders. `.spec.ts` is only for Playwright, in `apps/web/e2e/`, `apps/public/e2e/` and
`apps/embed/e2e/`.

**The config.** A workspace's `vitest.config.*` calls `nodePreset()`
(`vitest-config/node.ts`) or `reactPreset()` (`vitest-config/react.ts`) and
passes only what is local to it: an `include`, a setup file, an alias. The
options every workspace shares live in `vitest-config/defaults.ts`. Put a new
cross-workspace option there, not in each config.

**Imports, not globals.** The presets run with `globals: false`, so start every
file with `import { describe, it, expect, vi } from 'vitest'`. A missing import
is a lint error (`vitest/prefer-importing-vitest-globals`), and a
ReferenceError if it gets past lint. Use `it`, never `test`
(`vitest/consistent-test-it`).

**Cleanup is automatic, so don't write it.** Before every test the presets
clear every mock's call history, restore every `vi.spyOn`, and undo every
`vi.stubEnv` and `vi.stubGlobal`. React workspaces also unmount whatever the
last test rendered (`vitest-config/jsdom-setup.ts`). So:

- Don't write `afterEach(() => vi.restoreAllMocks())`,
  `beforeEach(() => vi.clearAllMocks())` or a manual unstub. They are no-ops.
  `vi.resetAllMocks()` is different: it also drops implementations, so keep it
  where a file wants that.
- Stub inside a test or a `beforeEach`, never at module scope or in
  `beforeAll`. Cleanup runs before each test, so a module-scope stub is undone
  before the first one runs.

**Env and globals: `vi.stubEnv` and `vi.stubGlobal`.**

```typescript
beforeEach(() => {
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'x'.repeat(32));
    vi.stubGlobal('fetch', fetchMock);
});

it('fails closed when the base URL is unset', () => {
    vi.stubEnv('VOXPOP_API_BASE_URL', undefined); // unsets it
    // ...
});
```

No `const original = process.env.X` plus a restore in `afterEach`, and no
`as unknown as typeof fetch`: `vi.stubGlobal` takes any value. The
`vox-pop/prefer-vi-stub` rule (`eslint-rules/prefer-vi-stub.mjs`) reports:

- `process.env.X = …` or `delete process.env.X` inside any function.
- An assignment to a `globalThis` / `global` / `window` property.
- Replacing `process.env` wholesale. That one is a correctness bug: `vi.stubEnv`
  writes through the env object vitest captured at startup, so after a swap
  every later stub misses.

The one exception is `process.env.X = …` at **module scope**, for a module that
reads env at import time and so needs the value before the file's
`await import(...)`. Each file runs in its own module graph, so a module-scope
assignment cannot leak into another file.

**`LOG_LEVEL`** is `silent` for every suite (the presets' `env`). Don't set it
in a test file.

**Types are checked.** vitest strips types without checking them, so every
workspace's `typecheck` script covers its tests. Packages that keep tests out
of their build `tsconfig.json` (`packages/ui`, `packages/brand-ui`,
`packages/hosted`) check them with a sibling `tsconfig.test.json`. A new
package that excludes tests from its build needs one too.

**BFF route tests use the harness in `apps/vox-pop-api/src/testing/`.** Route
tests in `apps/vox-pop-api/src/adapters/inbound/rest/` drive the real app with
`app().request(...)` and mock its seams. Three modules cover what every file
used to rebuild by hand:

- `session.ts` replaces the session verifier with one whose tokens say who
  they are. Mock it with the factory importing the module itself, because
  `vi.mock` is hoisted above the file's imports:

  ```typescript
  vi.mock('../../../lib/auth/session-verifier.js', () =>
      import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
  );
  ```

- `requests.ts` builds the request as its caller: `asUser(uid)`,
  `asResponder(uid)`, `systemAuth()` (which also stubs every caller's
  `SYSTEM_AUTH_TOKEN_<CALLER>`, so call it in a test or `beforeEach`;
  `withoutSystemSecrets()` unsets them all for a fail-closed case) and `jsonRequest(method, body, headers)`.
  No request sends a placeholder `Bearer t` beside a `verifyToken` mock in a
  `beforeEach`. Mock `verifyToken` only for a test that needs a claim beyond
  uid and audience.
- `factories.ts` builds typed fixtures by parsing through the shared Zod
  schemas: `makeProfile`, `profileMap`, `makeAntiphonyPost`,
  `makeAntiphonyReply`, `antiphonyOk` / `antiphonyError` / `antiphonyPage`,
  `makeConnectorConfig`, `makeScreeningRule`, the organization views. Their
  timestamps are `Date`s, except the Antiphony posts, which keep the string
  timestamps `callAntiphonyJson` actually returns. Compare a JSON body against
  a fixture through `wire(fixture)`.

Bindings are mocked in each file, spreading the original so every other
router `app.ts` mounts still loads:

```typescript
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    screeningService: { listRules: vi.fn(), createRule: vi.fn() },
}));
const { app } = await import('../../../app.js');
const { screeningService } = await import('../../../lib/ports/bindings.js');
```

**No `as never` for fixtures.** It type-checks against anything, so the fixture
can drift from the shape it replaces and nothing reports it. Build the value
with a factory. The `no-restricted-syntax` warning in the test lint block flags
every use. Where the untyped value is the point of the test, disable the line
and give the reason.

**Real Postgres, not a mocked `getSql()`.** Adapter tests in
`apps/vox-pop-api` boot PGlite through `createPgHarness()`
(`apps/vox-pop-api/src/adapters/outbound/postgres/testing/harness.ts`). Its
header explains why asserting on SQL strings proves nothing.

**Not vitest.** `eslint-rules/` and `packages/design-tokens` use `node --test`
on purpose, and `packages/design-tokens/eslint.config.mjs` turns the vitest
rules off for its tests.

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
| E2E | `apps/public/e2e/*.spec.ts` | Prompt and profile pages at a phone viewport; reply flow up to the phone-number step |
| E2E | `apps/embed/e2e/*.spec.ts` | The widget in a cross-origin iframe at 340–480px; error states; reply upload and handoff |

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

CI runs the suite in `.github/workflows/e2e.yml` (scoped to `apps/web/`, `apps/vox-pop-api/`, and `packages/`). It is **not** a required check.

### apps/public and apps/embed

```bash
npm run test:e2e -w @vox-pop/public
npm run test:e2e -w @vox-pop/embed
```

Same shape as apps/web's — each `playwright.config.ts` starts the BFF on its
own freshly seeded database (`.pglite/e2e-public`, `.pglite/e2e-embed`) plus the
app's dev server — and the same rate-limit opt-out. What they check is
different: **layout**, which jsdom cannot see.

-   **apps/public** runs at a phone viewport (`Pixel 7`), because the prompt
    page is pinned to one viewport and a phone is where it is tightest. The
    specs measure boxes: the Reply dot is on screen without scrolling, the
    legal footer is one line. Astro server-renders its React islands, so a
    button is visible before it works; `gotoHydrated()` in `e2e/fixtures.ts`
    waits for every `astro-island` to lose its `ssr` attribute before a spec
    clicks.
-   **apps/embed** puts the widget in a real cross-origin `<iframe>` on a
    stand-in creator page served by `page.route`, built like the published
    snippet, and checks the dots and title fit at 340, 400 and 480px wide. The
    reply spec records, asserts the anonymous `upload-pending` succeeds, and
    waits for the top frame to reach apps/public with `?pending=` — that page
    is stubbed too, so apps/public does not run. A reused local BFF must list
    `http://localhost:5173` in `ALLOWED_ORIGINS`, which `dev:stack` does not.

Both reply specs use Chromium's fake microphone (`--use-fake-device-for-media-stream`,
permission pre-granted) and stop before anything would text a real number.

CI runs them in `.github/workflows/e2e-public.yml` and
`.github/workflows/e2e-embed.yml`, each scoped to its app plus
`apps/vox-pop-api/` and `packages/`. Neither is a required check.

### Share video frame snapshots

```bash
node apps/web/scripts/share-video-frames.mjs --out <dir>
```

Bundles the real `draw.ts` with esbuild and renders a fixed set of scenarios in
headless Chromium, in both formats, to one PNG per scenario plus a contact sheet
per format. Not part of CI or `npm run test`: it is how you look at the share
video's frame (layout, captions, end card) after changing it, since no unit test
can. It encodes nothing, so it does not replace trying a real render on a
device. Without `--out` it writes to the OS temp dir.

## CI/CD
All in `.github/workflows/ci.yml`, on every push and pull request:
-   **Linting**: `npm run lint` (which includes `npm run lint:docs`).
-   **Type Checking**: `npm run typecheck` ensures monorepo type safety across all workspaces.
-   **Tests**: `npm run test -- --coverage`, plus the generated-file checks (`openapi:check -w @vox-pop/api`, `theme:check -w @vox-pop/mobile`).
-   **E2E**: `.github/workflows/e2e.yml` runs `npm run test:e2e -w @vox-pop/web` when `apps/web`, `apps/vox-pop-api`, or `packages/` change (not required; see above).
    `e2e-public.yml` and `e2e-embed.yml` do the same for `@vox-pop/public` and `@vox-pop/embed`.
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
