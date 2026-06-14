# Vox Pop API Reference

> **Version:** 0.1.0

## Public API (Open Core)

Interactive documentation lives on the canonical developer docs site,
[vox-pop-docs.web.app](https://vox-pop-docs.web.app) (Astro Starlight, deployed
from the public mirror `vox-pop-core/docs/`; planned custom domain
`docs.phonicfactory.com`). Its API reference is generated from
[`apps/core-api/openapi.json`](../apps/core-api/openapi.json) — the single
source of truth, produced from the live Hono route declarations via
`npm run gen:openapi -w @vox-pop/core-api`.

> apps/web is an *example app* built on the open core, not the docs home —
> `voxpop.app/docs` redirects to the Starlight site.

The public spec covers standard CRUD for:
- **Auth** — session management
- **Users** — profiles and handles
- **Prompts** — audio posts/questions
- **Replies** — audio replies to prompts
- **Uploads** — audio file uploads

### Quick Links
- OpenAPI spec: [`apps/core-api/openapi.json`](../apps/core-api/openapi.json)
- Developer docs: [vox-pop-docs.web.app](https://vox-pop-docs.web.app)
- AT Protocol Lexicons: [`/lexicons`](../lexicons/)

> **This doc vs. `specs/api-ledger.md`:** `API.md` (here) is the human-readable
> reference. [`specs/api-ledger.md`](../specs/api-ledger.md) is the **canonical
> machine inventory** — every `(method, path)` pair, its source file, auth, and
> response codec. When the two disagree, the ledger wins; the `port-route-to-core-api`
> skill requires a ledger row before any route is written.

---

## Private / Internal API

These endpoints are mostly **not** in the public OpenAPI spec — they power proprietary features, infrastructure, or internal tooling. (Exception: the AT Protocol OAuth endpoints below *are* in the public spec, since the Bluesky sign-in flow is public-facing — see that section.)

**Envelope:** unless explicitly noted as a carve-out, every endpoint here returns the standard envelope — `{ success: true, data: … }` on success (`data: null` for fire-and-forget acks), `{ success: false, error, requestId }` on failure. The per-endpoint notes below describe only the `data` payload.

### Cross-prompt reply feed

#### `GET /api/v1/replies/feed`
Cross-prompt composed view: a cursor-paginated feed of all replies across the authenticated user's prompts, newest first. Returns `{ items: ReplyViewPublic[], nextCursor }`. Served by core-api (`apps/core-api/src/adapters/inbound/rest/replies-feed.ts`).
- **Query:** `?limit&cursor&promptId?&status?&readStatus?&dateFrom?&dateTo?`
- **Note:** **Supersedes the retired `GET /api/v1/users/me/inbox`** — the legacy inbox endpoint no longer exists. "Inbox" was always a UI concept; the feed is the canonical primitive and other clients (mobile, etc.) consume it directly.

### Reply Lifecycle

#### `GET /api/v1/replies/{replyId}`
Single-reply lookup — deep-link recovery in the Replies tab. Owner-aware visibility (mirrors `GET /api/v1/replies`).
- **Returns:** `data` = `ReplyViewPublic`.

#### `PATCH /api/v1/replies/{replyId}/status`
Updates the status of a reply (archive, delete, restore). Only the prompt author can change reply status.
- **Body:** `{ status: 'live' | 'archived' | 'deleted' }`
- **Returns:** `data: null`.

#### `PATCH /api/v1/replies/{replyId}/notes`
Owner-only CRM note on a single reply.
- **Body:** `NoteSchema`
- **Returns:** `data: null`.

#### `POST /api/v1/replies/bulk-action`
Batch operation on multiple replies. Supports marking as read, archiving, deleting, and restoring.
- **Body:** `{ replyIds: string[], action: 'markRead' | 'archive' | 'delete' | 'restore' }`
- **Returns:** `data: null`.

#### `GET /api/v1/replies/search`
Full-text search across transcriptions of all replies to the authenticated user's prompts.
- **Query:** `q` (required, min 2 chars), `promptId?`, `status?` (`live`|`archived`|`all`), `dateFrom?`, `dateTo?`, `readStatus?` (`read`|`unread`|`all`)
- **Returns:** `data` = `{ items: ReplyViewPublic[], query: string }`.

### Organizations

#### `POST /api/v1/organizations`
Creates a new organization (the paid billing tier). Rate limited to 5 req/hour.
- **Body:** `{ name, slug, avatarUrl?, rssFeedUrl?, websiteUrl?, description? }`

#### `GET /api/v1/organizations/{orgId}`
Returns org details. Requires org membership.

#### `PATCH /api/v1/organizations/{orgId}`
Updates org details (name, slug, description, billingEmail, domain, etc.). Requires admin+.
- **Body:** `{ name?, slug?, description?, avatarUrl?, rssFeedUrl?, websiteUrl?, billingEmail?, domain? }`

#### `GET /api/v1/organizations/{orgId}/members`
Lists all members of an organization. Requires membership.

#### `POST /api/v1/organizations/{orgId}/members`
Directly adds a user as a member. Requires admin+.
- **Body:** `{ userId, role: "admin" | "member" }`

#### `PATCH /api/v1/organizations/{orgId}/members/{userId}`
Updates a member's role. Requires admin+. Cannot change owner role.
- **Body:** `{ role: "admin" | "member" }`

#### `DELETE /api/v1/organizations/{orgId}/members/{userId}`
Removes a member. Admin+ can remove others, any member can remove themselves (leave). Owner cannot be removed.

#### `POST /api/v1/organizations/{orgId}/invites`
Creates an invite to join the org. Expires after 7 days. Requires admin+.
- **Body:** `{ email, role: "admin" | "member" }`

#### `POST /api/v1/organizations/{orgId}/invites/{inviteId}`
Accepts a pending invite. Requires authentication.

#### `POST /api/v1/users/switch-org`
Switches the user's active org context by updating Firebase Auth custom claims. Pass null to switch back to personal context.
- **Body:** `{ orgId: string | null }`

### RSS

#### `POST /api/v1/rss/parse`
Validates and parses an RSS/Atom feed URL, returns normalized podcast metadata + the first 3 items (preview). Public; rate limited per IP.

> **Deprecated paths (removed):** the legacy `/api/v1/onboarding/import-rss` and `/api/v1/utils/parse-rss` were consolidated into this single endpoint and no longer exist — the only remaining references are the explanatory comment in `apps/core-api/src/adapters/inbound/rest/rss-parse.ts`. No client should call the old paths.
- **Body:** `{ url: string }`

### Notifications (Push Infra)

Served by **core-api** (`apps/core-api/src/adapters/inbound/rest/notifications.ts`, mounted at `app.ts`). Bearer-required; idempotent token writes.

#### `POST /api/v1/notifications/register-token`
Registers an FCM push token for the authenticated user (arrayUnion).
- **Body:** `FcmTokenRequestSchema` — `{ token: string }`

#### `POST /api/v1/notifications/disable-token`
Removes an FCM push token for the authenticated user (arrayRemove).
- **Body:** `FcmTokenRequestSchema` — `{ token: string }`

### Session (apps/web)

Session-cookie management lives on apps/web (the `__session` cookie is set on apps/web's own origin). Core-api stays cookie-agnostic — it verifies the cookie as a bearer when apps/web forwards it. See `specs/auth-architecture.md`.

#### `POST /api/v1/auth/session`
Exchanges a Firebase ID token (sent as `Authorization: Bearer <idToken>`) for a secure HTTP-only `__session` cookie. CSRF-protected via origin check; rate limited to 20/min per IP (`burst`).
- **Responses:** 200 (cookie set), 401 (invalid token), 429 (rate limited).

#### `DELETE /api/v1/auth/session`
Clears the `__session` cookie to sign the user out.

### AT Protocol

The **OAuth flow + publisher live on apps/web** (the redirect URI is registered to apps/web's origin, and the DPoP-bound session is held by the `@atproto/oauth-client-node` agent there — core-api stays ignorant of AT Proto sessions by design). The **identity-mutation endpoints** (`disconnect`, `prompts/{id}/atproto-uri`) are **core-api**, since they only touch the user/prompt records.

> **Public-spec note:** unlike the rest of this Private/Internal section, the public OAuth endpoints here (`authorize`, `callback`, `disconnect`, `client-metadata.json`) are published in the canonical generated spec (`apps/core-api/openapi.json`, rendered on the [developer docs site](https://vox-pop-docs.web.app)) once their core-api routes are instrumented with `@hono/zod-openapi` — the Bluesky sign-in flow is a public-facing surface.

#### `POST /api/v1/atproto/authorize`
Initiates the AT Protocol OAuth flow for an **already-authenticated** user connecting their Bluesky identity. Returns the authorization URL the frontend redirects the user to.
- **Body:** `{ handle: string }`

#### `POST /api/v1/atproto/authorize-login`
Initiates the AT Protocol OAuth flow for an **unauthenticated** user signing in via Bluesky. No Firebase session required. Encodes `mode: 'login'` in OAuth state so the callback can distinguish this path from the connect flow.
- **Body:** `{ handle: string }`

#### `GET /api/v1/atproto/callback`
OAuth callback handler. Dispatches on `state.mode`: `'connect'` writes `{ handle, did }` onto the existing user's record and redirects to `/settings`; `'login'` calls `POST /api/v1/system/atproto/signin` on core-api to find or create a Firebase user, sets a short-lived `__atproto_pending_token` HttpOnly cookie, and redirects to `/complete-atproto-login`.

#### `GET /api/v1/atproto/consume-token`
One-shot endpoint consumed by the `/complete-atproto-login` page. Returns the pending custom token from the `__atproto_pending_token` cookie and immediately clears it. Returns 400 if the cookie is absent or expired.

#### `GET /api/v1/atproto/client-metadata.json`
Serves the client metadata JSON that the PDS reads during the OAuth handshake. Production-only.

#### `POST /api/v1/atproto/publish-prompt`
Publishes a prompt to the authenticated viewer's AT Protocol PDS at the `com.voxpop.audio.prompt` lexicon. The viewer must have a linked Bluesky identity (`bluesky.did` on their user record). Returns the resulting `at://` URI on success.
- **Body:** `{ promptId: string }`
- **Errors:** 404 (prompt not found), 409 (no linked identity OR session expired — viewer should reconnect from Settings), 502 (PDS rejected the putRecord). The local prompt is unaffected by PDS-side failures.

#### `POST /api/v1/atproto/disconnect` *(core-api)*
Removes the linked Bluesky identity from the authenticated user's profile (inverse of the connect flow). Bearer-required.
- **Returns:** `{ success: true, data: null }`.

#### `PATCH /api/v1/prompts/{promptId}/atproto-uri` *(core-api, internal)*
Records the `at://` URI the publisher gets back from the PDS after a successful `repo.putRecord`. Owner or active-org member only; narrow-scope (only `atprotoUri` is settable). Called by the publish flow above, not directly by UI.
- **Body:** `{ atprotoUri: string }` (`at://…`)
- **Returns:** `{ success: true, data: null }`.

### Public Prompts

#### `GET /api/v1/prompts/public/{handle}/{promptId}`
Returns a public prompt by handle and prompt ID. Used by the public prompt page and embeds.

### Audio Uploads

#### `POST /api/v1/audio/upload-pending`

**Anonymous** pending-audio upload — the first leg of the cross-app submission
flow ([`README.md`](README.md) § Intentional decisions → Cross-App Submission Handoff). The
embed (`apps/embed`) POSTs recorded audio here without auth; the server stores it
as a *pending* upload and returns a claim token:

```json
{ "success": true, "data": { "pendingId": "pend_…" } }
```

The embed then redirects the top frame to `…/@handle/promptId?pending=<pendingId>`,
where the host app (`apps/web`) completes OTP login and binds the pending upload to
the now-authenticated uid. **Rate-limited `RATE_LIMITS.sensitive` (5/hr per IP)** —
no auth, so the per-IP cap is the abuse control. The `{ data: { pendingId } }`
envelope is load-bearing (`ReplyDot.submitPendingEmbed` reads `data.pendingId`).

### oEmbed & Rich Unfurls

#### `GET /api/oembed?url={url}&format=json`

oEmbed 1.0 endpoint (apps/web, `revalidate=300`) that turns a prompt URL into a
rich embed. Pass a canonical prompt URL (`https://<host>/@{handle}/{promptId}`);
returns a `type: "rich"` response:

```json
{
  "version": "1.0",
  "type": "rich",
  "provider_name": "Vox Pop",
  "title": "<prompt title>",
  "author_name": "<creator>",
  "html": "<iframe src=\"https://<host>/@handle/promptId?mode=embed\" width=\"480\" height=\"600\" frameborder=\"0\" allow=\"microphone\" style=\"border-radius:8px;border:1px solid #e5e7eb;\"></iframe>",
  "thumbnail_url": "<host>/@handle/promptId/opengraph-image",
  "thumbnail_width": 1200, "thumbnail_height": 630
}
```

`maxwidth`/`maxheight` query params clamp the iframe dimensions. Only
`format=json` is supported (`format=xml` → `501`).

**Two unfurl paths — know which platform uses which:**

1. **oEmbed-discovery platforms** (Slack, Discord, Notion, WordPress, …) read the
   `<link rel="alternate" type="application/json+oembed" href="…/api/oembed?url=…">`
   tag emitted in the prompt page `<head>` (via `generateMetadata().alternates`
   in `apps/web/src/app/(public)/[handle]/[promptId]/page.tsx`), then call this
   endpoint and render the returned `html` iframe inline.
2. **OpenGraph / Twitter-card scrapers** (X/Twitter, iMessage, link previews, and
   the in-app share cards) do **not** call oEmbed — they scrape the OG/Twitter
   meta tags + the dynamically-rendered card at
   `/@handle/promptId/opengraph-image` (the same image oEmbed points its
   `thumbnail_url` at). The **canonical URL** in the page head ties both paths to
   one address.

So a single shared link unfurls richly whether the destination speaks oEmbed or
just scrapes OpenGraph.

### Read Status

#### `POST /api/v1/prompts/{id}/read`
Marks a prompt as read for the authenticated user.

#### `POST /api/v1/replies/{id}/read`
Marks a reply as read for the authenticated user.

#### `POST /api/v1/users/badges/read`
Clears unread badge count for the authenticated user.

### People / CRM

Served by **core-api** (`apps/core-api/src/adapters/inbound/rest/people.ts`, mounted at `app.ts`). All bearer-required. The split list/detail endpoints exist to avoid sending full reply payloads on every page load.

#### `GET /api/v1/people/list`
Lightweight contact list: returns `EnrichedReplier[]` for the CRM sidebar. Accepts optional `?orgId` for org context.

#### `GET /api/v1/people`
Legacy full People-tab composite. Returns `{ repliers, enrichedRepliers, promptsWithReplies }` (replies projected through `toReplyViewPublic`). Prefer the split endpoints.

#### `GET /api/v1/people/{handle}/replies`
On-demand person-detail feed: returns `{ replies: ReplyViewPublic[], promptTitles }` when a contact is selected.

#### `GET /api/v1/people/{handle}/notes`
Reads per-viewer CRM notes/tags for a contact. Empty defaults (no 404) when no entry exists.

#### `POST /api/v1/people/{handle}/notes`
Writes/updates CRM notes for a contact (merge-write — partial updates don't clobber the other field). Auto-saves with debounce.
- **Body:** `NotesUpdateSchema` — notes ≤10K; tags ≤50 entries, ≤64 chars each.

### Screening Allowlist (Consumer Call App)

Canonical user-authored config served by **core-api** (tier 1, like call-forwarding) at `users/{uid}/private_data/screening/rules/*`. Phase 1 is CRUD only — the ring-through-vs-async *evaluation* is Phase-2 capture-all behavior in `apps/telephony`. All bearer-required. Ships ungated (the paid gate is the Phase-2 capture-all row in `docs/feature-gates.md`). See `specs/consumer-call-app.md` § 5.

A rule: `{ id, ownerId, e164, label, action: 'allow'|'screen', source: 'manual'|'contact-sync'|'callback', expiresAt, createdAt }`. A time-boxed exception is an `allow` rule with `expiresAt` set.

#### `GET /api/v1/users/me/screening`
Lists the viewer's rules, newest first. `data` = `ScreeningRuleRecord[]`.

#### `POST /api/v1/users/me/screening`
Creates a manual rule (server stamps `id`/`ownerId`/`createdAt`, `source: 'manual'`).
- **Body:** `ScreeningRuleInputSchema` — `{ e164 (E.164), action: 'allow'|'screen', label?, expiresAt? (ISO/epoch-ms or null) }`.

#### `PATCH /api/v1/users/me/screening/{ruleId}`
Partial update (`label` / `action` / `e164` / `expiresAt`). 404 if the rule doesn't exist. `id`/`ownerId`/`source`/`createdAt` are immutable.

#### `DELETE /api/v1/users/me/screening/{ruleId}`
Removes a rule (no-op if absent). `data: null`.

### Telephony / SIP — `apps/telephony` (tier-2, root-mounted)

These live on the **apps/telephony** deployable, not core-api, and are **root-mounted (not under `/api/v1/`)**. core-api's own `/api/v1/users/me/call-forwarding` + `/api/v1/call-forwarding/*` rows are the internal data-layer endpoints telephony reads/writes through; see `specs/api-ledger.md` for the full split.

#### `GET /users/me/phone-lookup`
Returns line type and carrier info for a phone number (Twilio Lookup v2 passthrough). Used during call-forwarding setup. Bearer-required (telephony pass-through).
- **Query:** `?phone=+1234567890`

#### `POST /webhooks/sip`
#### `POST /webhooks/sip/handle-input`
#### `POST /webhooks/sip/record`
#### `POST /webhooks/sip/verify-callback`
Twilio webhook callbacks for SIP/IVR flows. Return `text/xml` (TwiML). Not callable by clients; Twilio hits these directly.

### Phase 3 Preparation — serverProxy-parity read endpoints

Built ahead of the Phase 3 HTTP cutover ([specs/decoupling-migration.md](../specs/decoupling-migration.md)) so that the `serverProxy` abstraction has a 1:1 HTTP mapping for every Server Component call. Response shape is `{ success: true, data: <exact shape the corresponding service method returns> }` so the future HTTP `serverProxy` impl is a pure deserialize.

#### `GET /api/v1/users/handles`
Returns every public handle (doc IDs of the `handles` collection). Used by the sitemap generator. Public. Replaces the legacy `/api/v1/handles` endpoint.

#### `POST /api/v1/users/me/handle`
Claims or re-affirms the authenticated user's handle. Replaces `/api/v1/handles/claim`.
- **Body:** `{ handle: string }` (3-20 chars, lowercased, alphanumeric + underscore)
- **Returns:** `{ success: true, handle, domain }` on success; 409 with `{ status: 'error', message }` if the handle is taken.

#### `GET /api/v1/users/me/handle/available`
Handle availability check for the authenticated user. Replaces `/api/v1/handles/check`. Query param renamed `handle` → `candidate`.
- **Query:** `?candidate=<proposedHandle>`
- **Returns:** `{ available: true }` (free), `{ available: true, owned: true }` (already yours), or `{ available: false, reason: 'invalid' | 'taken' }`.

#### `GET /api/v1/resolve/{handle}`
Resolves a handle string to either `{ type: 'user', profile }` or `{ type: 'org', org }`, or `null` if unresolved. Public.

#### `GET /api/v1/users/{handle}/prompts`
Lists a user's prompts. Accepts handle or UID on the path (service falls back). Visibility-aware: owner sees live + archived, everyone else sees only live.
- **Query:** `?limit=20&cursor=<promptId>`

#### `GET /api/v1/users/{handle}/profile`
Aggregated profile-page payload — `{ profileUser, allPromptsWithReplies, repliers }`. Public.

#### `GET /api/v1/users/me/organizations`
Lists every organization the authenticated user is a member of, hydrated as OrganizationViews. Auth-required.

#### `GET /api/v1/organizations/slug/{slug}`
Resolves an organization by its public slug. Public; auth-optional — if present, `currentUserRole` reflects membership.

#### `GET /api/v1/organizations/slug/{slug}/profile`
Aggregated org-profile-page payload — `{ org, prompts, rssSummary }`. Public.

#### `GET /api/v1/organizations/{orgId}/prompts`
Lists prompts in an org context. Auth-required; requester must be a member.
- **Query:** `?limit=20&cursor=<promptId>&publicOnly=false`

### Admin & Dev

| Endpoint | Purpose |
|---|---|
| `/api/seed` | Seeds test data (dev only) |
| `/api/auth/dev-login` | Dev environment auth bypass |
| `/api/auth/e2e-login` | E2E test auth bypass |

> Removed since this table was last written: `GET /api/admin/fix-cors` (deleted in the Phase-4a decoupling — operator equivalent is `gcloud storage buckets update --cors-file=cors.json`) and `POST /api/v1/replies/update-author-data` (backfill route removed; no remaining handler).
