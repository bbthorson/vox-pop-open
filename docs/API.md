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

---

## Private / Internal API

These endpoints are **not** in the public OpenAPI spec. They power proprietary features, infrastructure, or internal tooling.

### AI (Proprietary)

#### `POST /api/v1/ai/summarize`
Summarizes text using Vertex AI. Rate limited to 10 req/15 min per user.
- **Body:** `{ text: string }`
- **Returns:** `{ success, summary }`

### Inbox

#### `GET /api/v1/inbox`
Server-composed view: fetches all replies across all of a user's prompts, sorted by date descending. Returns hydrated `ReplyView[]`.
- **Query:** `?includeArchived=true` to include archived replies.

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

### Onboarding

#### `POST /api/v1/onboarding/import-rss`
Validates and parses an RSS feed URL, returns podcast metadata for preview during onboarding. Rate limited to 10 req/min.

### Notifications (Push Infra)

#### `POST /api/v1/notifications/register-token`
Registers an FCM push token for the authenticated user.
- **Body:** `{ token: string }`

#### `POST /api/v1/notifications/disable-token`
Removes an FCM push token for the authenticated user.

### Public Prompts

#### `GET /api/v1/prompts/public/{handle}/{promptId}`
Returns a public prompt by handle and prompt ID. Used by the public prompt page and embeds.

### oEmbed

#### `GET /api/oembed?url={url}&format=json`
oEmbed 1.0 endpoint for Vox Pop prompts. Returns a rich-type response with an iframe embed. Supports auto-discovery via `<link>` tags in prompt page `<head>`. See [oembed.com](https://oembed.com/).

### Read Status

#### `POST /api/v1/prompts/{id}/read`
Marks a prompt as read for the authenticated user.

#### `POST /api/v1/replies/{id}/read`
Marks a reply as read for the authenticated user.

#### `POST /api/v1/users/badges/read`
Clears unread badge count for the authenticated user.

### People / CRM (Proprietary)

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

### Admin & Dev

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/fix-cors` | Admin CORS fix tool |
| `/api/seed` | Seeds test data (dev only) |
| `/api/auth/dev-login` | Dev environment auth bypass |
| `/api/auth/e2e-login` | E2E test auth bypass |
| `/api/v1/utils/parse-rss` | Internal RSS parsing utility |
| `/api/v1/replies/update-author-data` | Backfill/data maintenance |
