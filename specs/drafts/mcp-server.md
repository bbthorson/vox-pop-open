---
status: draft
last_validated: 2026-12-03
---

# Spec: Read-only MCP Server (`apps/vox-pop-api`)

**Status:** V1 implemented in `apps/vox-pop-api/src/adapters/inbound/mcp/` (inactive until `OAUTH_KV` is bound in `apps/vox-pop-api/wrangler.jsonc`).

## 1. Goal & Non-Goals

Give creators and producers a **read-only Model Context Protocol (MCP)** interface to their Vox Pop workspace so they can use their own AI clients (Claude, ChatGPT, Cursor, etc.) for show prep and audience research—for example:

> *"Find the most energetic replies to last week's prompt that mention transit, pull the best quotes, and check if any of those listeners have called in before."*

This fills the generative-AI gap left intentionally open when reply scoring moved to Cloudflare Clef (`clef-flash` produces typed sentiment/energy/engagement scores and cannot generate text; see [`docs/roadmap.md`](../../docs/roadmap.md) § AI Enrichment) without adding LLM inference cost to Vox Pop or building a bespoke chat UI inside `apps/web`.

### In scope (V1)
- Remote **Streamable HTTP** MCP endpoint mounted inside `apps/vox-pop-api` (`/mcp`).
- **Read-only** tools for prompts, replies (transcripts + Clef scores + filters), and non-PII listener/CRM context.
- **AT Protocol OAuth** via `@bbthorson/atproto-cf-auth` (reusing the creator DID-first identity model).
- Strict **PII omission** on all MCP responses (no phone numbers, emails, or raw contact identifiers sent to third-party LLMs).

### Out of scope (V1)
- Write / triage tools (`archive_reply`, `add_note`, `create_prompt`, `send_sms`). Revisit only after read-only usage is proven.
- Binary audio streaming over MCP (tools return transcripts, scores, and short-lived playback/dashboard links instead).
- Org / shared-space scoping (deferred until org OAuth and org-scoped projections ship; see [`specs/organizations.md`](../organizations.md)).
- Antiphony-level MCP (Antiphony only holds raw posts and transcripts; inbox state, Clef scores, prompt rollups, and CRM notes all live in Vox Pop's BFF).

---

## 2. Placement & Transport: Inside `apps/vox-pop-api`

Mount the MCP server at **`https://api.voxpop.audio/mcp`** as an inbound adapter inside `apps/vox-pop-api` (`apps/vox-pop-api/src/adapters/inbound/mcp/`), alongside `adapters/inbound/rest/`.

### Why inside the BFF (rather than a separate Worker)
1. **Direct access to composed views and domain helpers.** MCP handlers can call [`readInboxPage`](../../apps/vox-pop-api/src/lib/reply-feed.ts), [`composeRepliesForView`](../../apps/vox-pop-api/src/lib/composed-reply-view.ts), `listPeople`, `personEnrichmentsService`, and `getPromptAppStates` directly—no extra Worker hop and no pressure to prematurely expose internal REST schemas in `openapi.public.json`.
2. **Excluded from OpenAPI by construction.** `apps/vox-pop-api` already mounts plain `Hono` routers (system, admin, auth/session) alongside `OpenAPIHono` so they never leak into `openapi.json` or `openapi.public.json` (`apps/vox-pop-api/src/app.ts`).
3. **One deployable, local DB for auth state.** `apps/vox-pop-api` already owns the Postgres connection (for `@bbthorson/atproto-cf-auth` ephemeral state) and DID → `viewerUid` resolution, avoiding the HTTP round-trip `apps/web` has to make via `/api/v1/system/atproto-state`.

### Stateless Streamable HTTP transport
Follow the stateless pattern from `bbthorson/cotidal` (`src/lib/mcp/serve.ts`) using `@modelcontextprotocol/sdk`:
- Construct a fresh `McpServer` and `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per request.
- Return plain JSON responses rather than SSE streams (no V1 tool streams or pushes server notifications; no Durable Objects or in-memory session state required).

### Origin & CORS considerations
- **Routes:**
  - `/mcp` — authenticated Streamable HTTP MCP transport.
  - `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/token` — served by `@cloudflare/workers-oauth-provider`. Verify no collision with existing `/.well-known/jwks.json` (`SESSION_JWKS_PATH`).
  - `/oauth/authorize` and `/oauth/callback` — server-rendered consent page (no client JS) and AT Protocol OAuth callback handled inside the Worker.
- **CORS:** `apps/vox-pop-api`'s global `ALLOWED_ORIGINS` allowlist is scoped to `apps/web`. `@cloudflare/workers-oauth-provider` handles CORS on its discovery/registration/token endpoints; `/mcp` needs its own MCP-appropriate CORS handling so browser-based MCP clients (e.g., Claude web, MCP Inspector) can connect without loosening CORS on `/api/v1/*`.

---

## 3. Authentication & Authorization

Follow the two-layer OAuth pattern proven in `bbthorson/cotidal` (`src/lib/mcp/member-auth.ts`):

1. **MCP OAuth Authorization Server (`@cloudflare/workers-oauth-provider`):**
   - Wrap `apps/vox-pop-api`'s Worker `fetch` handler with an `OAuthProvider` built per-origin (matching how `cotidal`'s `withMemberSignIn` supports custom domain + `workers.dev` + loopback without cross-origin token replay).
   - Store registered clients, grants, and tokens (hashed and sealed) in a Cloudflare KV namespace binding (`OAUTH_KV` in `apps/vox-pop-api/wrangler.jsonc`).
   - **Graceful pass-through when unbound:** When `OAUTH_KV` is not bound (local dev without KV, CI, Vitest), the wrapper is a no-op and `/mcp` returns `404`—keeping existing local dev and tests unchanged.
   - **Scopes:** `voxpop:read` (baseline and only scope in V1). Grant `userId` is `encodeURIComponent(did)` (`workers-oauth-provider` rejects `:` in `userId`).
   - **Sealed grant props:** `{ did: string }`. On authenticated `/mcp` requests, the provider injects `ctx.props` and `ctx.auth`; `/mcp` reads the caller's identity exclusively from `ctx.props.did`.

2. **Creator Identity Proof (`@bbthorson/atproto-cf-auth` in identity mode):**
   - Vox Pop is the OAuth authorization server the assistant talks to; AT Protocol is *only* how the creator proves their DID on `/oauth/authorize`.
   - **The assistant never holds an AT Protocol token**, and because V1 is read-only against Vox Pop's BFF/Antiphony, Vox Pop does **not** need to retain an AT Protocol PDS session past `/oauth/callback` (same identity mode `apps/web/src/lib/atproto/auth.ts` already uses).
   - `/oauth/authorize` renders a minimal, script-free HTML consent page showing the assistant's name (flagged unverified if dynamically registered), redirect host, a warning for local/loopback redirects, and the read-only scope. Consent handle and upstream `state` are bound to the browser via single-use `__Host-` cookies.
   - On `/oauth/callback`, `@bbthorson/atproto-cf-auth` verifies the DID, revokes the upstream AT-Proto tokens, and calls `completeAuthorization({ props: { did }, userId: encodeURIComponent(did), ... })`.

3. **DID → Vox Pop account resolution & authorization:**
   - On each `/mcp` request (and ideally also on `/oauth/callback` before granting), resolve `did` → existing Vox Pop creator `uid`.
   - **No auto-provisioning:** If the DID has no Vox Pop account, refuse the grant / return `403` with a clear message pointing to onboarding.
   - Account status checks match `requireAuth()` (reject disabled/banned accounts).
   - Every tool is strictly viewer-scoped to the resolved `viewerUid`. No `orgId` or cross-user parameters.
   - **Rate limiting:** Apply a dedicated read-rate-limit bucket (comparable to `RATE_LIMITS.read`) keyed by `viewerUid`.

4. **Revocation (Settings integration — V1.1 or V1):**
   - Because grants are keyed by `encodeURIComponent(did)` in `OAUTH_KV`, listing and revoking connected assistants from `apps/web` Settings only requires a small BFF endpoint wrapping `oauthApi.listUserGrants` / `oauthApi.revokeGrant` (same pattern as `cotidal`'s `src/lib/settings/assistants.server.ts`). Signing out of `apps/web` does not disconnect assistants.

---

## 4. Privacy & PII Policy

Vox Pop already enforces server-side exposure rules via [`toReplierForOwner`](../../apps/vox-pop-api/src/lib/contact-pii.ts) (which drops `email`, internal fields, and `phoneNumber` for any replier with a public handle). However, `toReplierForOwner` still includes `phoneNumber` for handle-less (phone-only) callers so the creator can recognize them in the dashboard.

**For MCP, tighten one step further:**
- **Never return `phoneNumber` or `email`** in any MCP tool response—even for phone-only callers. Project replier identities with `toProfileViewBasic` (or an explicit MCP allowlist: `id`, `handle`, `displayName`, plus the creator's own `viewerDisplayName` label from `personEnrichmentsService`).
- **Never return `secretRef`, internal AT-Proto `cid`, or raw storage keys.**
- **Playback URLs:** Only return short-lived signed playback URLs on single-item reads (`get_reply`), never bulk-minted across list/search pages, and always include a stable dashboard link (`https://app.voxpop.audio/...`) so the producer can jump straight to the reply in Vox Pop.

*(Open check: confirm whether creator-written `notes` on replies/people are always safe to include—they are the creator's own text, so yes by default, with a note in docs that connected AI clients can read them.)*

---

## 5. Read-Only V1 Tool Surface

Keep the surface small and composable—four tools cover the core *"Help me find responses that..."* workflow.

### 5.1 `list_prompts`
Lists the creator's prompts so the model can map *"last week's episode"* or a topic to a `promptId`.

- **Inputs:**
  - `status?: 'open' | 'closed' | 'all'` (default `'all'`)
  - `limit?: number` (default `20`, max `50`)
  - `cursor?: string`
- **Returns:** `{ items: PromptItem[], nextCursor: string | null }`
  - `PromptItem`: `postId`, `title` / `text`, `createdAt`, `status`, `replyCount`, `lastReplyAt`, `transcript` (if prompt itself has audio transcript), `dashboardUrl`.

### 5.2 `search_replies`
The primary discovery tool. Unifies inbox browsing and transcript/score filtering into one tool so the model doesn't have to guess between `list` vs `search`.

- **Inputs:**
  - `promptId?: string` — scope to one prompt (thread root).
  - `query?: string` — optional case-insensitive substring match on transcript (min 2 chars when provided).
  - `status?: 'live' | 'archived' | 'all'` (default `'live'`).
  - `readStatus?: 'all' | 'read' | 'unread'` (default `'all'`).
  - `dateFrom?: string` / `dateTo?: string` (ISO-8601).
  - `sentiment?: 'Positive' | 'Negative' | 'Neutral'` *(Clef enrichment filter)*.
  - `energyLevel?: 'High' | 'Low' | 'Neutral'` *(Clef enrichment filter)*.
  - `minEngagementScore?: number` (`1–10`, *Clef enrichment filter*).
  - `limit?: number` (default `20`, max `50`).
  - `cursor?: string` (when no `query` is set; note bounded-scan behavior below).
- **Returns:** `{ items: ReplySummaryItem[], nextCursor: string | null, scanNote?: string }`
  - `ReplySummaryItem`: `replyId`, `promptId`, `createdAt`, `durationSec`, `isRead`, `status`, `author` (`{ id, handle?, displayName?, viewerDisplayName? }` — **no phone/email**), `transcript` (truncated to e.g. 500 chars with `transcriptTruncated: true` if longer, so 20 results don't blow up context), `sentiment?`, `energyLevel?`, `engagementScore?`, `notes?`, `dashboardUrl`.
- **Implementation note (bounded scan):**
  - Antiphony's `GET /posts` has no text-search or score-filter params. Just like `GET /api/v1/replies/search` (`SEARCH_SCAN_LIMIT = 100` in [`replies.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/replies.ts#L252)), filtering happens in-process after composition.
  - Extend [`matchesReplyFilters`](../../apps/vox-pop-api/src/lib/reply-feed.ts) (or add an enrichment predicate beside it) to support `sentiment`, `energyLevel`, and `minEngagementScore`.
  - When `scanNote` applies (e.g. "Searched the 100 most recent replies"), surface it honestly in the tool output so the model doesn't claim zero matches across all time.

### 5.3 `get_reply`
Fetches full detail for one reply found via `search_replies`.

- **Inputs:** `replyId: string`
- **Returns:** Full (untruncated) `transcript`, Clef scores (`sentiment`, `energyLevel`, `engagementScore`, `aiStatus`), `notes`, `durationSec`, `createdAt`, `promptId`, non-PII `author`, `dashboardUrl`, and a short-lived signed `playbackUrl` (if audio is available).
- **Authorization:** Verifies the viewer is the thread-root (prompt) owner—same ownership check as `GET /api/v1/replies/:postId`.

### 5.4 `get_person_history` *(optional in V1, high value for producers)*
Answers *"Has this listener replied before, and what notes do I have on them?"*

- **Inputs:** `personId: string` (or `handle?: string`)
- **Returns:**
  - Non-PII profile summary (`id`, `handle?`, `displayName?`, `viewerDisplayName?`)
  - Creator's CRM `notes` / `tags` (from `personEnrichmentsService`)
  - Rollup stats (`totalReplies`, `firstReplyAt`, `lastReplyDate`)
  - Recent replies from that person to the viewer's prompts (bounded, same `ReplySummaryItem` shape).

---

## 6. Tier Behavior

Per [`specs/positioning.md`](../positioning.md) and [`docs/roadmap.md`](../../docs/roadmap.md):
- **Transcription is free** on all tiers.
- **Clef scoring (`enrichment.ai-metadata`)** is `creator_pro` (never computed on free replies).

Two clean options for V1:
1. **Available to all creators (recommended for V1):** `search_replies` works on free accounts via transcript/date/prompt/status filters; Clef score filters (`sentiment`, `energyLevel`, `minEngagementScore`) naturally return matches only where scores exist (and tool metadata can note when the account doesn't have AI scoring enabled).
2. **Gate `/mcp` behind `creator_pro`:** Keep MCP as a paid differentiator once billing ships.

Starting with (1) during pre-launch / beta lets you dogfood and test with early creators immediately, and gating later is a one-line middleware check.

---

## 7. Testing Strategy

Following [`specs/testing-strategy.md`](../testing-strategy.md):
- **Unit tests (Vitest + in-memory PGlite):**
  - Tool handler tests for all 4 tools: happy paths, empty results, pagination/truncation, Clef filter predicates.
  - **Authz & isolation tests:** creator A cannot read creator B's prompts, replies, or person notes; unknown DID gets `403` without creating a user row.
  - **PII redaction contract test:** assert that `phoneNumber` and `email` never appear anywhere in serialized MCP tool outputs, even for phone-only (handle-less) repliers.
  - **OpenAPI isolation test:** existing `openapi-contract.test.ts` continues to pass and emits zero `/mcp` or `/.well-known/oauth-*` paths.

---

## 8. Decisions & Implementation Plan

### Settled decisions
- **Endpoint:** `https://api.voxpop.audio/mcp` inside `apps/vox-pop-api`.
- **Auth & transport:** `@cloudflare/workers-oauth-provider` (`OAUTH_KV`) + `@bbthorson/atproto-cf-auth` (identity mode) + stateless `WebStandardStreamableHTTPServerTransport` (JSON responses), mirroring `bbthorson/cotidal`.
- **V1 tool cut:** Read-only — `list_prompts`, `search_replies` (100-reply bounded scan + Clef score filters), `get_reply`, and `get_person_history`.
- **PII policy:** Omit `phoneNumber` and `email` from all MCP responses, even for phone-only callers.

### Implementation outline
1. **Dependencies & bindings (`apps/vox-pop-api`):**
   - Add `@modelcontextprotocol/sdk`, `@cloudflare/workers-oauth-provider`, and `@bbthorson/atproto-cf-auth` to `apps/vox-pop-api/package.json`.
   - Provision a Cloudflare KV namespace (`vox-pop-oauth`) and bind it as `OAUTH_KV` in `apps/vox-pop-api/wrangler.jsonc`.
2. **OAuth wrapper & consent flow (`apps/vox-pop-api/src/adapters/inbound/mcp/`):**
   - `oauth.ts` — per-origin `OAuthProvider` wrapper around the Worker's `fetch` handler (no-op pass-through when `OAUTH_KV` is unbound), `voxpop:read` scope, `grantUserId(did)`.
   - `authorize.ts` — server-rendered HTML consent page (`/oauth/authorize`) + `@bbthorson/atproto-cf-auth` identity-mode callback (`/oauth/callback`) backed by Postgres state storage and `__Host-` cookies.
3. **MCP server & read-only tools:**
   - `serve.ts` — stateless `WebStandardStreamableHTTPServerTransport` handler reading `ctx.props.did`, resolving `did` → `viewerUid` (no auto-provisioning, account-status check, rate limit).
   - `tools.ts` — `list_prompts`, `search_replies`, `get_reply`, `get_person_history` with strict PII allowlist projection and transcript truncation on list/search.
4. **Tests & verification:**
   - Unit tests for tool handlers, cross-user isolation, unknown-DID rejection, PII redaction contract, and OpenAPI exclusion (`openapi-contract.test.ts`).
5. **Follow-up (V1.1):**
   - Connected Assistants section in `apps/web` Settings backed by `listUserGrants` / `revokeGrant`.
