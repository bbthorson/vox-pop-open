# @vox-pop/web

Next.js (App Router) Creator Dashboard application deployed to Cloudflare Workers (`vox-pop-inbox` via `@opennextjs/cloudflare`). This is the human-facing inbox where content creators manage their audio prompts, listen to listener replies, review CRM notes, and configure call routing.

---

## 1. Directory Structure

*   `src/app/`: Next.js App Router folders grouped by concern:
    *   `(dashboard)/`: The main authenticated workspace (Inbox feed, CRM panel, and Performance metrics).
    *   `(focus)/`: Dedicated distraction-free pages (e.g. Onboarding wizard, prompt creation, account settings).
    *   `(auth)/`: Session login and AT Protocol OAuth redirect callbacks.
    *   `api/`: Same-origin Next.js helper routes (session cookie set/clear, CSP report parsing, dev-login).
*   `src/components/`: Dashboard features, custom layouts, and providers.
*   `src/hooks/`: Local hooks (e.g., `useOnboarding`, `useAuthedQuery`).
*   `src/lib/api/`: The API transport bridge (`serverProxy`).

---

## 2. Key Architecture Seams

### A. The serverProxy Bridge
Server components (RSCs) **must not** make direct database queries. They use `serverProxy` (from `@vox-pop/bff-client` / `src/lib/api/server-proxy.ts`) which mediates all data-fetching over HTTP via the BFF gateway (`apps/vox-pop-api` on `:8091`).
*   Methods wrap HTTP responses in React `cache()` for request-scoped deduplication.

### B. Transport-Concierge Auth
Never manually construct `Bearer` headers inside UI components.
*   **Server Components**: Handled automatically by `serverProxy` (which forwards the browser's session cookie as an Ed25519 bearer token).
*   **Client Components**: Use the `authenticatedApi` client returned by the `useAuthenticatedApi()` hook.

### C. Route Group Auth Boundaries
The separation between `(dashboard)` and `(focus)` is an intentional, hard auth boundary. It ensures that authenticated session logic and heavier features are loaded only when explicitly required.

---

## 3. Local Development

### Full Dev Stack (Preferred)
Starts the entire monorepo stack (PGlite database, Hono BFF, Next.js dashboard, public site, and seed data):
```bash
# Run from the repository root directory
npm run dev:stack
```

### Testing
*   Unit/Component tests: `npm run test -w @vox-pop/web` (Vitest)
*   End-to-End browser tests: `npm run test:e2e` (Playwright)

---

## 4. BFF API Endpoints

These endpoints are internal helper APIs for the Creator Dashboard BFF:

*   **Authentication & Session**:
    *   `DELETE /api/v1/auth/session`: Sign out. Revokes the refresh-token family server-side and clears session cookies.
    *   `POST /api/v1/auth/session/refresh`: Renews this browser's session by spending the HttpOnly refresh cookie, returning the new expiry.
*   **AT Protocol (Bluesky integration) OAuth**:
    *   `POST /api/v1/atproto/authorize-login`: Initiates OAuth authorization flow with Bluesky/AT Protocol.
    *   `POST /api/v1/atproto/authorize-responder`: Starts AT Protocol sign-in for a **replier** on the capture surface (apps/public). A form POST answered with a redirect; the callback hands a one-time code back to the prompt page, which redeems it at the BFF's `POST /api/v1/auth/atproto/responder`. See `apps/web/src/lib/atproto/responder-handoff.ts`.
    *   `POST /api/v1/atproto/authorize-responder-link`: Starts the `link-responder` OAuth ceremony so a phone-verified replier can link their own AT Protocol account from the reply-sent screen using a single-use link ticket.
    *   `GET /api/v1/atproto/callback`: OAuth callback endpoint that handles authorization code swap.
    *   `GET /api/v1/atproto/callback/mobile`: apps/mobile's OAuth callback, redirecting to `voxpop://auth/callback`.
    *   `GET /api/v1/atproto/client-metadata.json`: Exposes the AT Protocol OAuth client metadata document.
    *   `POST /api/v1/atproto/exchange-code`: apps/mobile redeems the one-time handoff code from its `voxpop://auth/callback` deep link for the session JWT pair. The browser login needs no such step: the callback sets the session cookie itself.
    *   `GET /api/v1/atproto/posting/status`: Returns whether the signed-in creator has connected optional Atmosphere posting permissions.
    *   `POST /api/v1/atproto/posting/connect`: Starts the `connect-posting` OAuth flow to request narrow video/post publishing permissions.
    *   `POST /api/v1/atproto/posting/disconnect`: Revokes and deletes the creator's stored Atmosphere posting session.
    *   `POST /api/v1/atproto/posting/prompts/{promptId}`: Uploads a rendered square or vertical video (with optional captions and alt text) and publishes the two-post thread to the creator's AT Protocol account.
    *   `DELETE /api/v1/atproto/posting/prompts/{promptId}`: Deletes the published Bluesky thread for `{promptId}` and clears its stored state.
    *   `GET /api/v1/atproto/posting/prompts/{promptId}/engagement`: Fetches advisory Bluesky engagement counts (likes, reposts, quotes, replies) for a published prompt thread.
*   **oEmbed**:
    *   `GET /api/oembed`: Implements the oEmbed provider specification to return iframe embed codes for voice prompts.
*   **Observability & Diagnostics**:
    *   `POST /api/client-error`: Sink for browser-side errors caught by React error boundaries to report them server-side.
*   **Development & Testing Bypasses** (gated by `VOXPOP_LOCAL_DEV=true`):
    *   `POST /api/auth/dev-login`: Signs in as one of the seeded fixtures (`{ "as": "free" | "pro" }`, default `free`).
    *   `POST /api/auth/e2e-login`: Signs in as an arbitrary `{ uid }`, left unonboarded for testing onboarding redirects.
    *   Test data comes from `npm run seed:dev -w @vox-pop/api`, which `npm run dev:stack` runs at boot.

