# Testing Strategy

## Overview
Our testing strategy focuses on ensuring critical user flows work reliably while maintaining a fast development loop. We use a combination of manual verification with Firebase Emulators and automated unit/integration tests.

## Levels of Testing

### 1. Manual Verification (Emulator)
This is our primary method for testing complex flows like Authentication and Onboarding.
-   **Tools**: Firebase Emulators (Auth, Firestore, Storage, Functions).
-   **Command**: `npm run dev:stack` (unified: emulators + core-api + apps/web + seed). It does **not** start `apps/public` — run that separately with `npm run dev -w @vox-pop/public` (port 3002) when testing the public capture surface. See `docs/local-dev.md`.
-   **Key Flows**:
    -   **Phone Auth**: Verified using the `/test-login` page.
    -   **Onboarding**: Verified by creating a new user and completing the profile setup.

### 2. Unit Tests
Used for testing utility functions, hooks, and isolated logic.
-   **Tools**: Vitest.
-   **Command**: `npm run test`
-   **Scope**:
    -   `src/lib/utils.ts`
    -   Zod schemas in the `@vox-pop/shared` workspace (records/views/api-codecs), plus the data/auth seams in `@vox-pop/web-api` and `@vox-pop/web-auth`
    -   Custom hooks (e.g., `use-badge-counts.ts`)

### 3. Integration Tests
Used for testing API routes and backend logic.
-   **Tools**: Vitest + Firebase Emulator.
-   **Scope**:
    -   API Routes (`src/app/api/...`)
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
| API Routes | `src/app/api/**/*.test.ts` | All v1 endpoints (auth, prompts, replies, people, audio, etc.) |
| Services | `src/services/*.test.ts` | Prompts, replies, RSS, users |
| Components | `src/components/**/*.test.tsx` | AudioPlayer, UI primitives, login widgets, dashboard |
| Config/Utils | `src/config/*.test.ts`, `src/lib/*.test.ts` | Dashboard config, storage client, master account |
| Hooks | `src/hooks/*.test.ts` | Dashboard data, prompt creation |
| E2E | `e2e/*.spec.ts` | Auth, dashboard protection, layout, performance |

## CI/CD
-   **Linting**: `npm run lint` runs on every commit.
-   **Type Checking**: `npm run typecheck` ensures type safety.
-   **Build**: `npm run build` verifies the app builds successfully.

## Embed Reply Flow (manual)

The `EmbedWidget` reply flow involves anonymous Firebase Auth → audio upload → phone-number verification for identity linking. Two notes that don't apply to the on-site flow above:

-   **Firebase Auth test numbers** (for real Firebase Auth, not the emulator): phone `+1 555-555-5555`, code `123456`. Use these to verify the link step without sending real SMS. In dev mode (`NODE_ENV=development`), the widget UI surfaces a tip with these credentials.
-   **CORS prerequisite**: anonymous Storage uploads fail unless the bucket has CORS configured for your local origin. Run `node apps/web/src/scripts/apply-cors.js` to apply `cors.json`, and confirm `cors.json` lists `http://localhost:3000` (apps/web) and `http://localhost:3002` (apps/public), or your dev port.
-   **Troubleshooting "Credential already in use"**: repeated tests with the same test number can trip this when the anonymous user tries to link to an existing phone account. Clear local storage/cookies to start with a fresh anonymous user.

## Emulator Testing (Dashboard UI)

**Local dev ports:** the inbox/dashboard (`apps/web`) runs on `http://localhost:3000`; the public capture surface (`apps/public`) runs on `http://localhost:3002` (`next dev -p 3002`); core-api runs on `:8090` (the Firestore emulator owns `:8080`). `npm run dev:stack` starts emulators + core-api + apps/web together; `apps/public` is **not** part of `dev:stack` — start it separately with `npm run dev -w @vox-pop/public` (port 3002).

To test the dashboard with real data against Firebase emulators:

1. **Start emulators** (in a separate terminal):
   ```bash
   npx firebase emulators:start --only auth,firestore,storage
   ```

2. **Start the dev server**:
   ```bash
   npm run dev -w @vox-pop/web
   ```
   Ensure `NEXT_PUBLIC_USE_FIREBASE_EMULATOR=true` is set in `apps/web/.env.local`.

3. **Log in as the test user**:
   ```bash
   curl -X POST http://localhost:3000/api/auth/dev-login
   ```
   This creates a session cookie for `devtester` (uid: `dev-test-user-001`).
   The cookie is `httpOnly` — it won't appear in `document.cookie` but is sent with requests.

4. **Seed test data**:
   ```bash
   curl http://localhost:3000/api/seed
   ```
   Seeds 3 prompts, 6 replies, and 3 CRM records for the test user.

5. **Browse the dashboard** at `http://localhost:3000/dashboard/prompts`.

**Key routes:**
- Prompts (inbox): `/dashboard/prompts`
- People (CRM): `/dashboard/people`
- `/dashboard` redirects to `/dashboard/prompts`

**Notes:**
- Dev login and seed routes are NOT versioned (they live at `/api/auth/dev-login` and `/api/seed`, not under `/api/v1/`).
- The emulator banner ("Running in emulator mode") appears at the bottom of the page when connected.
