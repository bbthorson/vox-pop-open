---
status: active
last_validated: 2026-07-16
---

# Testing Strategy

## Overview
Our testing strategy focuses on ensuring critical user flows work reliably while maintaining a fast development loop. We use a combination of manual verification with Firebase Emulators and automated unit/integration tests.

## Levels of Testing

### 1. Manual Verification (Emulator)
This is our primary method for testing complex flows like Authentication and Onboarding.
-   **Tools**: Firebase Emulators (Auth, Firestore, Storage, Functions).
-   **Command**: Dev stack is run by launching the Firebase Emulators (`npx firebase emulators:start`), the Hono BFF (`npm run dev -w @vox-pop/api` on port 8080), the Web Dashboard (`npm run dev -w @vox-pop/web` on port 3000), and the public capture surface (`npm run dev -w @vox-pop/public` on port 3002).
-   **Key Flows**:
    -   **Phone Auth**: Verified using the login flow.
    -   **Onboarding**: Verified by creating a new user and completing the profile setup.

### 2. Unit Tests
Used for testing utility functions, hooks, and isolated logic.
-   **Tools**: Vitest.
-   **Command**: `npm run test`
-   **Scope**:
    -   Utility functions.
    -   Zod schemas in the `@vox-pop/shared` workspace (records/views/audio), plus the data/auth seams in `@vox-pop/hosted` and `@vox-pop/web-auth`.
    -   Custom hooks (e.g., `use-badge-counts.ts`)

### 3. Integration Tests
Used for testing BFF API routes, outbound adapters, and backend logic.
-   **Tools**: Vitest + Firebase Emulator.
-   **Scope**:
    -   BFF API Routes (`apps/vox-pop-api/src/adapters/inbound/rest/**/*.test.ts`).
    -   Cloud Functions (tested via emulator triggers).

## Authentication Testing
We use a dedicated "Service Layer" pattern to make auth testable.
-   **`AuthService`**: An interface that abstracts Firebase Auth.
-   **`FirebaseAuthService`**: The real implementation.
-   **Mocking**: In tests, we can mock `AuthService` to simulate login states without hitting the real Firebase Auth service.

### Phone Auth Verification
Since phone auth involves external providers (SMS), we verify it manually in the emulator:
1.  Go to `/test-login`.
2.  Enter a phone number.
3.  Check emulator logs for the OTP.
4.  Enter OTP to login.

## Running Tests

**Important:** Always run vitest through the workspace, not from the monorepo root with full paths:
```bash
# Correct — runs from apps/web with proper alias resolution
npm run test -w @vox-pop/web

# Also correct — run specific test files
npm run test -w @vox-pop/web -- src/components/audio/AudioPlayer.test.tsx

# WRONG — path aliases (@/) won't resolve
npx vitest run apps/web/src/components/audio/AudioPlayer.test.tsx
```

## Test Coverage Areas

| Area | Location | Coverage |
|------|----------|----------|
| API Routes (BFF) | `apps/vox-pop-api/src/adapters/inbound/rest/**/*.test.ts` | All BFF v1 endpoints (auth, posts, people, orgs, etc.) |
| Services / Adapters | `apps/vox-pop-api/src/adapters/outbound/**/*.test.ts` | Firebase and outbound adapter layers |
| Components | `src/components/**/*.test.tsx` | UI primitives, player widgets, login widgets, dashboard components |
| Hooks | `src/hooks/*.test.ts` | Frontend custom hook logic |
| E2E | `e2e/*.spec.ts` | End-to-end auth, dashboard protection, layout, and performance |

## CI/CD
-   **Linting**: `npm run lint` runs on every commit.
-   **Type Checking**: `npm run typecheck` ensures type safety.
-   **Build**: `npm run build` verifies the app builds successfully.

## Embed Reply Flow (manual)

The `EmbedWidget` reply flow involves anonymous Firebase Auth → audio upload → phone-number verification for identity linking. Two notes that don't apply to the on-site flow above:

-   **Firebase Auth test numbers** (for real Firebase Auth, not the emulator): phone `+1 555-555-5555`, code `123456`. Use these to verify the link step without sending real SMS. In dev mode (`NODE_ENV=development`), the widget UI surfaces a tip with these credentials.
-   **CORS prerequisite**: anonymous Storage uploads fail unless the bucket has CORS configured for your local origin. Run `gsutil cors set cors.json gs://<bucket>` to apply `cors.json`, and confirm `cors.json` lists `http://localhost:3000` (apps/web), `http://localhost:3002` (apps/public), and `http://localhost:8080` (BFF), or your dev ports, plus the production domains.
-   **Troubleshooting "Credential already in use"**: repeated tests with the same test number can trip this when the anonymous user tries to link to an existing phone account. Clear local storage/cookies to start with a fresh anonymous user.

## Emulator Testing (Dashboard UI)

**Local dev ports:** the inbox/dashboard (`apps/web`) runs on `http://localhost:3000`; the public capture surface (`apps/public`) runs on `http://localhost:3002`; the Hono BFF (`apps/vox-pop-api`) runs on `http://localhost:8080`. Start each workspace service as needed during emulator runs.

To test the dashboard with real data against Firebase emulators:

1. **Start emulators** (in a separate terminal):
   ```bash
   npx firebase emulators:start --only auth,firestore,storage
   ```

2. **Start the BFF and Web servers**:
   ```bash
   npm run dev -w @vox-pop/api
   npm run dev -w @vox-pop/web
   ```
   Ensure emulator variables are set in the respective `.env.local` files.

3. **Log in as the test user**:
   ```bash
   curl -X POST http://localhost:3000/api/auth/dev-login
   ```
   This creates a session for `devtester` (uid: `dev-test-user-001`) via the BFF.
   Post `{"as":"pro"}` to land on `dev-pro-user-001` instead — the `creator_pro`
   fixture, which is how you see a gated feature open rather than its upsell.

4. **Test data is already seeded.** `npm run dev:stack` runs
   `npm run seed:dev -w @vox-pop/web` before the servers start; run it again by
   hand after an emulator wipe. (The old `GET /api/seed` route was deleted
   2026-08-15 — see `docs/tech-debt.md` § Drift #8.)

5. **Browse the dashboard** at `http://localhost:3000/dashboard/prompts`.

**Key routes:**
- Prompts (inbox): `/dashboard/prompts`
- People (CRM): `/dashboard/people`
- `/dashboard` redirects to `/dashboard/prompts`

**Notes:**
- The dev login routes are NOT versioned — they live at `/api/auth/dev-login` and `/api/auth/e2e-login` on **apps/web**, not under `/api/v1/`. They hold no database access of their own: both call the BFF's `POST /api/v1/system/dev/users`, which 404s unless `VOXPOP_USE_EMULATOR` is set.
- The emulator banner ("Running in emulator mode") appears at the bottom of the page when connected.
