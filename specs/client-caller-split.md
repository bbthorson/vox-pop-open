# Client-side `/api/v1/*` caller split — decision spec

**Status:** Option B approved 2026-04-26. Phase 1 ([apps#371](https://github.com/bbthorson/vox-pop/pull/371)) and phase 2 attempt ([apps#372](https://github.com/bbthorson/vox-pop/pull/372)) shipped; phase 2 hit a CSP+`/auth/session` carve-out gap and is being fixed in phase 2.1 (in flight). Phase 4+ (handler retirement, auth-cookie domain consolidation) is detailed in [`specs/auth-end-state.md`](auth-end-state.md). This file documents the original decision; the auth-end-state spec is the live roadmap.

**Recommendation (kept for record):** Option B (full flip, except `/auth/session`). Phased rollout via env-var gate, keep apps/web as a fallback during burn-in.

## Why this decision matters

The 2026-04-26 transport flip (`CORE_API_BASE_URL`, commit `9f93866`) moved RSC server-side `/api/v1/*` traffic to apps/core-api. **Client-side traffic still hits apps/web** because `apps/web/src/lib/api/client.ts:11` hardcodes `BASE = '/api/v1'` (a relative path that resolves to the apps/web origin). Until that splits, every `/api/v1/*` route handler in apps/web has to keep working — which means parallel maintenance across both backends, and any bug in apps/web that core-api already fixed (like the [PR #367](https://github.com/bbthorson/vox-pop/pull/367) private-prompt visibility leak) sits exposed until someone notices.

Three weeks ago the assumption was "5 client-side flows bypass the flip" (memo at `memory/project_migration_current_state.md` sub-goal #6). The 2026-04-26 audit on top of `specs/api-ledger.md` revised that to **31 distinct `(method, path)` callers** spanning the entire dashboard. The original framing — "small set of unmigrated edge cases" — doesn't match reality: the dashboard's full API consumption flows through apps/web today.

## Current state — verified inventory

### Transport architecture (single chokepoint)

```
client component
  └─ uses `useAuth().authenticatedApi.X(path, body)` or imports `api` directly from @/lib/api/client
       └─ apps/web/src/lib/api/authenticated-client.ts (Bearer + 401 retry wrapper)
            └─ apps/web/src/lib/api/client.ts:11
                 const BASE = '/api/v1';   ← single chokepoint for all client traffic
                 fetch(`${BASE}${path}`, …) → apps/web's local /api/v1/* handlers
```

`authenticated-client.ts` is intentionally a thin wrapper — its top-comment explicitly frames `client.ts` as "the future XRPC transport layer" pluggable for DID-based auth. The `BASE` constant is the right extension point.

### Caller inventory (31 distinct `(method, path)` flows)

The audit reviewed every file with `'use client'` plus every hook + helper that runs in the browser. **All 31 client-side calls go through `api` or `authenticatedApi`** — no raw `fetch('/api/v1/...')`, no inline `<audio src='/api/v1/...'>`. The audio proxy URL is built via a `getAudioProxyUrl()` factory at `apps/web/src/config/dashboard.ts:17`.

Endpoint groups, ordered by group:

| Group | Endpoints | Callers |
| :-- | :-- | :-- |
| Auth/session | `POST /auth/session`, `DELETE /auth/session` | `FirebaseAuthProvider`, `LoginWidget`, `AuthGate` |
| Reply lifecycle | `POST /replies`, `GET /replies?promptId=…`, `POST /replies/{id}/notes`, `POST /replies/bulk-action`, `PATCH /replies/{id}/status` | `ReplyDot`, `PublicPrompt`, `ReplyDetailPanel`, `RecentPromptsListClient`, `use-bulk-actions`, `use-reply-status` |
| Prompt lifecycle | `PATCH /prompts/{id}/status`, `DELETE /prompts/{id}` | `RecentPromptsListClient`, `PromptActionBar` |
| User profile | `GET /users/me`, `PATCH /users/me`, `POST /users/me/delete`, `POST /users/switch-org`, `POST /handles/claim`, `GET /handles/check?handle=…` | `AppLayout`, `SettingsForm`, `OrgContextSwitcher`, `use-onboarding` |
| Atproto | `POST /atproto/authorize`, `POST /atproto/disconnect` | `SettingsForm` |
| IVR (call-forwarding) | `GET/POST/DELETE /users/me/call-forwarding`, `POST /users/me/call-forwarding/verify` | `CallForwardingSetup` |
| People (CRM) | `GET /people/list`, `GET /people/{handle}/notes`, `POST /people/{handle}/notes`, `GET /people/{handle}/replies` | `DashboardClient`, `PersonProfilePanel`, `PersonSignalsPanel` |
| Notifications | `POST /notifications/{register,disable}-token` | `use-notifications` |
| Audio proxy | `GET /audio?url=…` (`<audio src>` strings) | `config/dashboard.ts`, `ReplyDetailPanel`, `ReplyListItem` |

### Bug found during the audit

**`apps/web/src/components/features/dashboard/OrgContextSwitcher.tsx:40`** has `api.post('/api/v1/users/switch-org', { orgId })`. Since `api` already prepends `BASE = '/api/v1'`, the actual fetch URL is `/api/v1/api/v1/users/switch-org` — a 404. Org-switching from this caller has been broken since the path was added; nobody noticed because multi-org isn't shipped to users yet (per `memory/project_default_org_membership.md`). **Fix is one line** (drop the `/api/v1` prefix). Worth fixing as a separate small PR — it's not load-bearing on this design decision but should not be forgotten.

### CORS posture on apps/core-api

**Zero CORS middleware today.** `apps/core-api/src/app.ts` only wires `requestId` + `errorHandler` middleware globally; routes opt into rate-limit per-endpoint. Cross-origin browser calls would currently fail with "No 'Access-Control-Allow-Origin' header is present on the requested resource."

This is a **prerequisite** for any flip that lets the browser hit core-api directly. Hono ships an official `cors()` middleware (`hono/cors`) — adding it is straightforward, but the allowlist needs to be deliberate (apps/web's production origin, the App Hosting custom domain, localhost for dev).

## Options

### Option A — Status quo: keep all 30 apps/web `/api/v1/*` handlers (except auth/session) indefinitely

apps/web stays a dual-mode deployment: it both renders (RSC) and serves the public API for browser callers. Core-api remains the source of truth for RSC traffic only.

**Pros:**
- Zero migration cost. Today's setup works.
- Same-origin: no CORS, no preflight latency, no cross-origin cookie weirdness.
- No public-mirror sync risk for client-flow code.

**Cons:**
- **Drift becomes endemic.** As endpoints evolve (new field, new auth rule), both backends must be updated in lock-step. The 2026-04-26 audit found one HIGH security bug in apps/web that core-api had already fixed in PR #364; that exact failure mode reproduces on every endpoint change. The deep-audit machinery doesn't scale to "every PR forever."
- **The open-source carve-out drifts.** The public mirror only contains apps/core-api. As apps/web `/api/v1/*` handlers diverge to fix browser-specific issues, the public surface no longer represents the project's full API.
- **apps/web can never slim down.** The Phase 4a goal of "thin RSC + auth-cookie management on apps/web; everything else in core-api" is permanently blocked.
- Two codepaths forever for every endpoint = two test surfaces, two security reviews, two security-gap sweeps.

### Option B (recommended) — full flip: client traffic to core-api, except `/auth/session`

Change `client.ts:11` from `const BASE = '/api/v1';` to use a build-time-resolvable env var (`NEXT_PUBLIC_CORE_API_BASE_URL`) with a relative-path fallback for local dev. Add CORS middleware to core-api allowlist-ing the apps/web production origin + custom domain + localhost. Delete apps/web's `/api/v1/*` handlers (except `/auth/session`) once dashboard is verified on the new transport.

**Pros:**
- Single source of truth for all `/api/v1/*` (except cookie management).
- apps/web slims to RSC + auth-cookie management. Phase 4a goal achieved.
- No more drift between backends. Future bugs fix once.
- Open-core mirror represents the full public API.
- One BASE-constant change covers all 30 callers — no per-caller migration.

**Cons:**
- **CORS lift (small but careful).** `hono/cors` middleware. Allowlist must include apps/web's prod domain (`voxpop.phonicfactory.com`), the `vox-pop` App Hosting default origin, plus `localhost:9002` for dev. Wildcard is unsafe (cookies + creds).
- **Browser preflight on mutations.** Any POST/PATCH/DELETE with `content-type: application/json` triggers a CORS preflight (`OPTIONS`). Adds one RTT per first-of-its-kind request per origin per session. Mitigatable with `Access-Control-Max-Age: 7200` (browser caches the preflight result for 2h). Not a meaningful UX regression for a low-frequency app.
- **Bearer-token flow is unchanged.** `authenticated-client.ts` already attaches `Authorization: Bearer <id-token>`. Cross-origin sends those headers fine (with credentials mode set correctly).
- **Cookie-based auth doesn't carry across origins.** `/auth/session` MUST stay on apps/web (already by design). Other callers can't rely on `__session` cookie — they all use bearer tokens already, so this is a no-op verification, not new work.
- **Rollback path narrows.** Once apps/web `/api/v1/*` handlers are deleted, rolling back means redeploying the deleted handlers. Mitigated by the phased rollout below.

### Option C — Hybrid: only auth-required client traffic to core-api; public traffic stays on apps/web

Sketch: introduce a second client (`coreApi`) for authenticated traffic, keep `api` (anon) on the apps/web origin. Migrate caller-by-caller as opportune.

**Pros:** Smaller CORS surface (only need apps/web origin allowlisted on auth-required routes). Smaller delete-radius on apps/web.

**Cons:**
- **Two clients with different bases is a bug magnet.** A caller picks the wrong one and silently bypasses CORS or hits the wrong backend.
- The audit identified zero callers that benefit from same-origin public access. Client-side public reads (`GET /handles/check`, `GET /audio`, etc.) are fine cross-origin.
- Hybrid is the "minimum viable indecision" — pays half the migration cost without any of the simplification benefit. Strict subset of Option B's drawbacks without its full payoff.

### Option D — Thin proxy: apps/web `/api/v1/*` becomes pass-through to core-api

Keep apps/web's handlers; rewrite each as a 5-line proxy that forwards to core-api.

**Pros:** Zero CORS work. Zero client-side migration.

**Cons:**
- **Adds a hop per browser request.** Browser → apps/web → core-api. Doubles fanout, adds 50–100ms median.
- apps/web still maintains 30 handler files. Drift moves from "two handlers" to "one handler + one proxy stub", but the proxy stub still has to be updated when the response shape changes. Net: no maintenance savings.
- Defeats the goal — apps/web is meant to stop being an API origin for browser callers, not to stay a forwarding origin.

## Recommended path: Option B, phased

Each phase is independently shippable. Rollback is a single env-var flip until phase 3.

### Phase 1 — CORS on core-api + env-var-gated client base (no behavior change yet)

Single PR.

- Add `hono/cors` middleware to `apps/core-api/src/app.ts`. Allowlist (full origins with scheme — browsers send the complete `Origin` header): `https://voxpop.phonicfactory.com`, `https://vox-pop--vox-pop-simple.us-east4.hosted.app`, `https://vox-pop-core-api--vox-pop-simple.us-east4.hosted.app` (self, harmless), `http://localhost:9002` (apps/web's dev port per `CLAUDE.md`). Allow methods: `GET,POST,PATCH,DELETE,OPTIONS`. Allow headers: `Authorization,Content-Type,X-Request-ID,Idempotency-Key`. Expose headers: `X-Request-ID`. Credentials: true (for the `/auth/session` cookie path that occasionally proxies-through during local dev). Max-age: 7200.
- Modify `apps/web/src/lib/api/client.ts:11` to resolve BASE at runtime:
  ```ts
  const BASE = process.env.NEXT_PUBLIC_CORE_API_BASE_URL
    ? `${process.env.NEXT_PUBLIC_CORE_API_BASE_URL}/api/v1`
    : '/api/v1';
  ```
  Without the env var, behavior is unchanged (relative path). With the env var, all 30 callers retarget core-api.
- Set `NEXT_PUBLIC_CORE_API_BASE_URL` in `apphosting.yaml` for the `vox-pop` (apps/web) backend. Default `unset` in production for now — phase 1 only ships the *capability* to flip, not the flip itself.
- Add a **smoke test**: a vitest case asserting `client.ts` correctly composes the URL when the env var is set. Plus a manual run-book entry for testing the flipped state in dev.

This phase is reversible by env-var unset. No `/api/v1/*` handlers deleted yet. Both backends still handle browser traffic if the env var stays unset.

### Phase 2 — Flip the env var, burn in for ≥ 24h

- Set `NEXT_PUBLIC_CORE_API_BASE_URL` to `https://vox-pop-core-api--vox-pop-simple.us-east4.hosted.app` in apps/web's `apphosting.yaml`. Redeploy.
- Run the dashboard end-to-end: load, create reply, edit profile, switch org (after fixing the OrgContextSwitcher path bug), upload audio, mark replies read, etc.
- Use `mcp__plugin_firebase_firebase__apphosting_fetch_logs` on the `vox-pop-core-api` backend to confirm browser-origin requests are landing (look for `Origin: https://voxpop.phonicfactory.com` in the access logs).
- Burn-in window: ≥ 24h. Per `memory/feedback_solo_user_rollout_style.md`, no synthetic traffic / cohort gating; Brad is the only user, and a 24h window catches anything that breaks under real use.
- **Rollback:** unset the env var, redeploy. apps/web's `/api/v1/*` handlers still exist and will catch traffic again immediately.

### Phase 3 — Delete apps/web's `/api/v1/*` handlers (except auth/session + the 4 web-only-by-design)

- Once phase 2 has been stable for 24h+, delete every `apps/web/src/app/api/v1/*/route.ts` file EXCEPT:
  - `/auth/session` — by design (cookie management, per-origin)
  - `/csp-report` — by design (browser auto-send, CSP-coupled)
  - `/webhooks/sip/*` — by design (Twilio IVR webhooks)
  - `/users/me/call-forwarding/*` — IVR config, hosted-only per `memory/project_ivr_stays_hosted.md`
  - `/users/me/phone-lookup` — IVR-related, hosted-only
  - `/atproto/*` — currently `web-only-deferred`; will move to core-api in a later PR (`memory/project_browser_origin_endpoints_stay.md` § "atproto endpoints reclassified"). For phase 3, **keep** the atproto handlers for now; remove only when atproto moves to core-api.
- Update `specs/api-ledger.md` rows: remove the `apps/web file` column for each retired endpoint, change status from `parity` to `core-only`. Total parity row count drops from 55 to ~12 (the atproto + IVR + auth/session rows + audio proxy if we keep that on apps/web for `<audio src>` reasons — see "open question" below).
- Update `memory/project_migration_current_state.md` — sub-goal #6 retired.
- This phase is **not reversible** without redeploying the deleted code, but phase 2's 24h burn-in is the gate for that finality.

### Phase 4 (drive-by) — fix the OrgContextSwitcher path bug

Independent of the above; can ship anytime. One-line: drop `/api/v1` from `apps/web/src/components/features/dashboard/OrgContextSwitcher.tsx:40`.

## Open questions to resolve before phase 1

1. **Audio proxy URL strings (`/api/v1/audio?url=…`).** These are rendered into `<audio src>` and `<a href>` and accessed by the browser directly (not via `fetch`, so no Authorization header). Two sub-options:
   - (a) Keep `/api/v1/audio` on apps/web for browser-direct access (since signed-URL redirects work cross-origin too, but the upstream `apphosting.yaml` env var doesn't help URL-string composition).
   - (b) Update `getAudioProxyUrl()` factory to compose against `NEXT_PUBLIC_CORE_API_BASE_URL`.
   - Recommendation: **(b)** for consistency. The 302 redirect to signed GCS URL works the same regardless of origin.

2. **Allowlist origin discovery.** Need to confirm what `voxpop.phonicfactory.com` actually resolves to in production (is the App Hosting backend behind it?), and whether the Vercel-style preview deploys (if any) need pattern-matched allowlist entries. Run `gh api ... apphosting backends` or check apphosting.yaml.

3. **Should we add a dev-mode CORS bypass?** During local dev with `npm run dev` in apps/web (`http://localhost:9002`) hitting core-api on `http://localhost:8080`, we need CORS allowlist entries. Confirm whether other dev origins exist (mobile dev, embed dev) and add them if so.

4. **Idempotency-Key passthrough.** Apps/core-api's `POST /prompts` reads `Idempotency-Key` per `apps/core-api/src/lib/idempotency.ts`. Cross-origin browsers can send custom headers, but only if listed in `Access-Control-Allow-Headers`. The CORS middleware allowlist must include `Idempotency-Key`.

5. **`X-Request-ID` exposure.** apps/core-api echoes the inbound request ID in the response header for distributed tracing. CORS `expose-headers: X-Request-ID` lets browser code read it.

## Verification

- **Phase 1:** smoke test passes; setting `NEXT_PUBLIC_CORE_API_BASE_URL` in dev redirects `api.get('/users/me')` to core-api (verify via Network panel).
- **Phase 2:** dashboard renders identically; no console errors; core-api logs show browser-origin requests.
- **Phase 3:** `find apps/web/src/app/api/v1 -name route.ts` returns only the by-design retain list (auth/session, csp-report, sip/*, call-forwarding/*, phone-lookup, atproto/*, audio if kept).
- **Across all phases:** the OrgContextSwitcher fix lands so org-switching actually works when called.
