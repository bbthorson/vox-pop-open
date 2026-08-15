# @vox-pop/web

Next.js (App Router) Creator Dashboard application. This is the human-facing inbox where content creators and podcasters manage their audio prompts, listen to responder replies, review CRM notes, and adjust settings.

---

## 1. Directory Structure

*   `src/app/`: Next.js App Router folders grouped by concern:
    *   `(dashboard)/`: The main authenticated workspace (Inbox feed, CRM panel, and Performance metrics).
    *   `(focus)/`: Dedicated distraction-free pages (e.g. Onboarding wizard, prompt creation, account settings).
    *   `(auth)/`: Session login, SMS OTP verify, and AT Protocol OAuth redirect callbacks.
    *   `api/`: Same-origin Next.js helper routes (session cookie set/clear, CSP report parsing).
*   `src/components/`: Dashboard features, custom layouts, and providers.
*   `src/hooks/`: Local hooks (e.g., `useOnboarding`, `useAuthedQuery`).
*   `src/lib/api/`: The API transport bridge (`serverProxy`).

---

## 2. Key Architecture Seams

### A. The serverProxy Bridge
Server components (RSCs) **must not** make direct database queries or import from `@vox-pop/core/services/*`. They must use `serverProxy` (located in `src/lib/api/server-proxy.ts`) which mediates all data-fetching over HTTP via Hono `core-api`.
*   Methods named `getCached*` wrap HTTP responses in React `cache()` for request-scoped deduplication.

### B. Transport-Concierge Auth
Never manually construct `Bearer` headers inside UI components.
*   **Server Components**: Handled automatically by `serverProxy` (which forwards the browser's session cookie as a bearer token).
*   **Client Components**: Use the `authenticatedApi` client returned by the `useAuthenticatedApi()` hook.

### C. Route Group Auth Boundaries
The separation between `(dashboard)` and `(focus)` is an intentional, hard auth boundary (shipped in PR #397). It ensures that the heavy Firebase Web SDK chunks are only loaded when explicitly required, keeping anonymous routes light and preventing auth context collisions.

---

## 3. Local Development

### Full Dev Stack (Preferred)
Starts the entire monorepo stack (Next.js, Hono API, seed script, and database emulators):
```bash
# Run from the repository root directory
npm run dev:stack
```

### Isolated Mock Mode
If you only need to style UI components or edit layout files, you can bypass the database and Hono API dependencies entirely:
```bash
# Runs only Next.js in-memory with offline dummy seed data
VOXPOP_USE_MOCK_API=true NEXT_PUBLIC_USE_MOCK_API=true npm run dev
```

### Testing
*   Unit/Component tests: `npm run test` (Vitest)
*   End-to-End browser tests: `npm run test:e2e` (Playwright)

---

## 4. BFF API Endpoints

These endpoints are internal helper APIs for the Creator Dashboard BFF:

*   **Authentication & Session**:
    *   `DELETE /api/v1/auth/session`: Sign out. Revokes the refresh-token family server-side and clears all three login cookies.
    *   `POST /api/v1/auth/session/refresh`: Renews this browser's session by spending the HttpOnly refresh cookie, returning only the new expiry (the credentials come back as `Set-Cookie`). Exists because middleware renews on document navigations only, which leaves a tab that never navigates stranded once the 15-minute session JWT lapses. Callers must single-flight it — concurrent redemptions of one refresh token read as theft and burn the family.

    (There is no `POST /api/v1/auth/session`. It existed to trade a Firebase ID token for a session cookie; identity phase 2 made the BFF issue the session JWT directly to the AT Protocol callback, so there is nothing left to trade.)
*   **AT Protocol (Bluesky integration) OAuth**:
    *   `POST /api/v1/atproto/authorize-login`: Initiates OAuth authorization flow with Bluesky/AT Protocol.
    *   `POST /api/v1/atproto/authorize`: Redirects to the AT Protocol identity provider.
    *   `GET /api/v1/atproto/callback`: OAuth callback endpoint that handles authorization code swap.
    *   `GET /api/v1/atproto/callback/mobile`: apps/mobile's OAuth callback, a separately registered `redirect_uri`. Every exit — success or failure — is a 302 to the `voxpop://auth/callback` deep link, which the shared callback above cannot guarantee because it only learns the client is mobile *after* the code exchange. Note the redirect URI must be supplied at both authorize and callback time; the OAuth library does not persist it.
    *   `GET /api/v1/atproto/client-metadata.json`: Exposes the AT Protocol OAuth client metadata document.
    *   `GET /api/v1/atproto/consume-token`: Swaps the temporary login token for session credentials.
    *   `POST /api/v1/atproto/exchange-code`: apps/mobile's counterpart to `consume-token` — redeems the one-time handoff code from the `voxpop://auth/callback` deep link for a Firebase custom token. A native app cannot read the HttpOnly cookie `consume-token` relies on.
    *   `POST /api/v1/atproto/publish-prompt`: Publishes prompt updates/actions to the user's AT Protocol feed.
*   **oEmbed**:
    *   `GET /api/oembed`: Implements the oEmbed provider specification to return iframe embed codes for voice prompts.
*   **Observability**:
    *   `POST /api/client-error`: Sink for browser-side errors caught by the React error boundaries (`error.tsx` / `global-error.tsx`); forwards them to GCP Error Reporting server-side (rate-limited, returns 204).
*   **Development & Testing Bypasses** (emulators only; both provision through the BFF's `POST /api/v1/system/dev/users` — `apps/web` holds no Firebase Admin SDK):
    *   `POST /api/auth/dev-login`: Signs in as one of the two seeded fixtures (`{ "as": "free" | "pro" }`, default `free`).
    *   `POST /api/auth/e2e-login`: Signs in as an arbitrary `{ uid }`, left **unonboarded** (profile with an empty handle) — what the `/onboard`-redirect spec needs.
    *   Test data comes from `npm run seed:dev -w @vox-pop/web`, which `npm run dev:stack` runs at boot. The old `GET /api/seed` route was deleted 2026-08-15 (`docs/tech-debt.md` § Drift #8) — it had no callers and wrote two field shapes the read path ignores.

