# Vox Pop API Reference

> **Version:** 0.1.0

## Public API (Open Core)

Interactive documentation is available at [voxpop.app/docs](https://voxpop.app/docs), powered by Scalar and generated from [`docs/openapi.yaml`](./openapi.yaml).

The public spec covers standard CRUD for:
- **Auth** — session management
- **Users** — profiles and handles
- **Prompts** — audio posts/questions
- **Replies** — audio replies to prompts
- **Uploads** — audio file uploads

### Quick Links
- OpenAPI spec: [`docs/openapi.yaml`](./openapi.yaml)
- Scalar UI: [`/docs`](https://voxpop.app/docs)
- AT Protocol Lexicons: [`/lexicons`](../lexicons/)

> **This doc vs. `specs/api-ledger.md`:** `API.md` (here) is the human-readable
> reference. [`specs/api-ledger.md`](../specs/api-ledger.md) is the **canonical
> machine inventory** — every `(method, path)` pair, its source file, auth, and
> response codec. When the two disagree, the ledger wins; the `port-route-to-core-api`
> skill requires a ledger row before any route is written.

---

## Private / Internal API

These endpoints are **not** in the public OpenAPI spec. They power proprietary features, infrastructure, or internal tooling.

### Inbox

#### `GET /api/v1/users/me/inbox`
Apps/web-private composed view: fetches all replies across all of a user's prompts, sorted by date descending. Returns hydrated `ReplyView[]`.
- **Query:** `?includeArchived=true` to include archived replies.
- **Note:** This endpoint exists only in apps/web. Core-api exposes the primitives (`/users`, `/prompts`, `/replies`); the inbox composition lives here because "inbox" is a UI concept, not a resource. Other clients (mobile, etc.) compose the same view client-side.

### Reply Lifecycle

#### `PATCH /api/v1/replies/{replyId}/status`
Updates the status of a reply (archive, delete, restore). Only the prompt author can change reply status.
- **Body:** `{ status: 'live' | 'archived' | 'deleted' }`
- **Returns:** `{ status: 'success' }`

#### `POST /api/v1/replies/bulk-action`
Batch operation on multiple replies. Supports marking as read, archiving, deleting, and restoring.
- **Body:** `{ replyIds: string[], action: 'markRead' | 'archive' | 'delete' | 'restore' }`
- **Returns:** `{ status: 'success', count: number }`

#### `GET /api/v1/replies/search`
Full-text search across transcriptions of all replies to the authenticated user's prompts.
- **Query:** `q` (required, min 2 chars), `promptId?`, `status?` (`live`|`archived`|`all`), `dateFrom?`, `dateTo?`, `readStatus?` (`read`|`unread`|`all`)
- **Returns:** `{ replies: ReplyViewPublic[], query: string }`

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

### Notifications (Push Infra) — apps/web only

Push token registration is hosted-product UX, not an open-core primitive — `/notifications/*` was removed from `@vox-pop/core-api`.

#### `POST /api/v1/notifications/register-token`
Registers an FCM push token for the authenticated user.
- **Body:** `{ token: string }`

#### `POST /api/v1/notifications/disable-token`
Removes an FCM push token for the authenticated user.

### AT Protocol — apps/web only

The AT Protocol OAuth flow lives on apps/web because the redirect URI is registered to apps/web's origin. The publisher also lives here because the DPoP-bound session is held by the `@atproto/oauth-client-node` agent on this side — core-api stays ignorant of AT Proto sessions by design.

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

### People / CRM (apps/web only)

People-tab endpoints are hosted-product CRM features — `/people/*` was removed from `@vox-pop/core-api`. The endpoints below are served by apps/web's same-origin route handlers.

#### `GET /api/v1/people/list`
Lightweight contact list: returns `{ enrichedRepliers }` for the CRM sidebar. Avoids sending full reply payloads on every page load.

#### `GET /api/v1/people`
Legacy full people endpoint. Returns all contacts with full reply data. Prefer the split endpoints below.

#### `GET /api/v1/people/{handle}/replies`
On-demand: returns `{ replies, promptTitles }` when a specific person is selected in the CRM.

#### `GET /api/v1/people/{handle}/notes`
Reads CRM notes for a contact.

#### `POST /api/v1/people/{handle}/notes`
Writes/updates CRM notes for a contact. Auto-saves with debounce.

### Telephony / SIP

#### `GET /api/v1/users/me/phone-lookup`
Returns line type and carrier info for a phone number (Twilio Lookup v2). Used during call forwarding setup.
- **Query:** `?phone=+1234567890`

#### `POST /api/v1/webhooks/sip`
#### `POST /api/v1/webhooks/sip/handle-input`
#### `POST /api/v1/webhooks/sip/record`
Twilio webhook callbacks for SIP/IVR flows. Not callable by clients.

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
| `GET /api/admin/fix-cors` | Admin CORS fix tool |
| `/api/seed` | Seeds test data (dev only) |
| `/api/auth/dev-login` | Dev environment auth bypass |
| `/api/auth/e2e-login` | E2E test auth bypass |
| `/api/v1/replies/update-author-data` | Backfill/data maintenance |
