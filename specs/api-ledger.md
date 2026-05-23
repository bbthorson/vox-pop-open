# `/api/v1/*` Ledger

**Status:** built 2026-04-26, refreshed 2026-05-22 (added `POST /api/v1/system/rate-limit/check` for PR-F3b stage 1). **80 unique `(method, path)` pairs.** This is the canonical inventory; the `port-route-to-core-api` skill (Step 0) requires every port to verify the row here before any code is written.

## Envelope contract (post envelope-Phase-4)

Every `/api/v1/*` endpoint that returns JSON conforms to this shape:

- **Success:** `{ success: true, data: T }` — `data` is the entire payload. Use `data: null` for fire-and-forget responses (DELETE acks, mark-read, badge resets).
- **Paginated success:** `{ success: true, data: { items: T[], nextCursor: string | null } }` — the cursor nests INSIDE `data`, not as a sibling. Established in envelope-Phase-3.
- **Failure:** `{ success: false, error: { message: string, code?: string }, requestId: string }` — `error` carries the payload, `requestId` stays top-level for correlation. Established in envelope-Phase-4.

Both shapes are discriminated by `success: boolean`. The client-side `unwrapEnvelope` helper in `apps/web/src/lib/api/envelope.ts` (and its `apps/mobile/src/lib/envelope.ts` mirror) returns `data` on success and throws `ApiError` carrying `error.message` on failure.

Construct error responses through `errorEnvelope(c, message, opts?)` from `apps/core-api/src/lib/error-envelope.ts` (and the `apps/telephony/src/lib/error-envelope.ts` mirror) — do not hand-roll the shape. The ESLint rule `vox-pop/no-success-envelope-extras` blocks regressions on the success path by failing builds that emit `c.json({success: true, ...})` with any key other than `data` (or missing `data` entirely).

Carve-outs that intentionally don't conform:

- `GET /api/v1/audio` returns a 302 redirect, not JSON.
- `POST /api/v1/audio/upload-pending` returns a bare `{ pendingId }` — anonymous embed-flow endpoint, never migrated to the envelope. Tracked as a residual carve-out.
- Telephony's SIP webhooks return `text/xml` (TwiML).
- `POST /api/v1/csp-report` and `DELETE /users/me/call-forwarding` (telephony) return `204 No Content` with no body.

## Why this exists

Phase 4a's port plan organized work by "batches" (A1: user reads, A2: reply reads, …). The "22 endpoints ported across batches A1–A7" headline turned out to be a count of *routes/PRs*, not method handlers — and the actual gap (~15 endpoints missed) only surfaced when the transport flip caused the dashboard to crash on `/api/v1/people/list`. The lesson: track at the `(method, path)` level, not the batch level. See `memory/feedback_port_audit_method_level.md`.

## How to use this file

- **Adding a new endpoint:** add it to apps/core-api first (see `port-route-to-core-api` skill). Then add a row here with `status: core-only` (or `telephony-only` if it lives in apps/telephony).
- **Removing or renaming an endpoint:** update or delete the row in the same PR that touches the route handler.
- **Spot-check before merging port PRs:** grep the file mentioned in the row to confirm the export still exists.
- **apps/web parity is historical**: post the apps/web `/api/v1/*` retirement (PR-A through PR-F3a, mid-2026), apps/web only serves `/auth/session`, `/atproto/*`, and `/csp-report` under `/api/v1/*`. Every other `/api/v1/*` row is core-only. The `apps/web file` column is retained on the surviving rows for traceability and on retired rows is left as `—`.

## Status legend

- **`core-only`** — apps/core-api serves it. Default for everything `/api/v1/*` post the apps/web retirement. Includes rows that were ported from apps/web (and whose apps/web counterpart has been deleted) plus rows that were always core-api-native (verb aliases, system-auth endpoints, etc.). The notes column may carry a historical PR reference (e.g. "ported PR-A") for traceability.
- **`web-only-by-design`** — intentionally never moved off apps/web. Auth/session (per-origin cookie management), csp-report (browser-coupled). See `memory/project_browser_origin_endpoints_stay.md`.
- **`web-only-deferred`** — lives in apps/web for now but the port is open (not by-design-permanent). Currently: atproto OAuth endpoints. See `memory/project_browser_origin_endpoints_stay.md` § "atproto endpoints reclassified".
- **`telephony-only`** — served by apps/telephony, the tier-2 Twilio integration service. Mobile + dashboard browser callers hit it directly (no apps/web proxy as of PR-E4); Twilio reaches the SIP webhooks directly. Path shape on telephony is root-mounted, NOT `/api/v1/*`.
- **`parity`** — both apps/web and apps/core-api serve this `(method, path)`. Now **zero rows** — preserved in the legend in case future endpoints have a transitional dual-home window.
- **`gap`** — apps/web has it, core-api does not. Zero rows; preserved for completeness.

## Ledger

Sorted by `path`, then `method`.

| status | method | path | apps/web file | core-api / telephony file | auth | request schema | response shape | notes |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| web-only-deferred | POST | /api/v1/atproto/authorize | `apps/web/src/app/api/v1/atproto/authorize/route.ts:18` | — | bearer-required | `{ handle }` | `{ url }` | Initiates AT Proto OAuth flow |
| web-only-deferred | GET | /api/v1/atproto/callback | `apps/web/src/app/api/v1/atproto/callback/route.ts:14` | — | public | none | 302 redirect to `/settings?atproto=...` | OAuth callback from PDS. See `memory/project_browser_origin_endpoints_stay.md` |
| web-only-deferred | GET | /api/v1/atproto/client-metadata.json | `apps/web/src/app/api/v1/atproto/client-metadata.json/route.ts:13` | — | public | none | OAuth client metadata JSON | Consumed by PDS during authorization |
| core-only | POST | /api/v1/atproto/disconnect | — | `apps/core-api/src/adapters/inbound/rest/atproto.ts:23` | bearer-required | none | `{ success: true, data: null }` | Removes AT Protocol identity from user profile. Ported PR-F3b stage 2; client carve-out in `apps/web/src/lib/api/client.ts` SAME_ORIGIN_PATHS updated to drop this path. |
| core-only | GET | /api/v1/audio | — | `apps/core-api/src/adapters/inbound/rest/audio.ts:38` | public | none (query: `url`) | 302 redirect to signed GCS URL | Audio proxy for `<audio src>`; phase 1 of signed-URL migration |
| core-only | POST | /api/v1/audio/upload | — | `apps/core-api/src/adapters/inbound/rest/audio-upload.ts:51` | bearer-required | `multipart/form-data` | `{ success: true, data: { audioUrl } }` | 25 MB max; allowed: m4a/mp4/mpeg/webm/ogg/wav. Renamed from legacy `/uploads/audio` in the post-flip cleanup. |
| core-only | POST | /api/v1/audio/upload-pending | — | `apps/core-api/src/adapters/inbound/rest/audio-upload-pending.ts:48` | public | `multipart/form-data` | `{ pendingId }` (envelope carve-out — bare object) | Anonymous embed-redirect; rate-limit `sensitive`; 10-min TTL. Renamed from legacy `/uploads/pending`. |
| web-only-by-design | POST | /api/v1/auth/session | `apps/web/src/app/api/v1/auth/session/route.ts:15` | — | cookie | none | `{ status: 'success' }` (apps/web-local pre-envelope shape; permanent here — endpoint is web-only-by-design) | Next.js session cookie management (per-origin). Stays on apps/web permanently |
| web-only-by-design | DELETE | /api/v1/auth/session | `apps/web/src/app/api/v1/auth/session/route.ts:35` | — | cookie | none | `{ status: 'success' }` (apps/web-local pre-envelope shape; permanent here — endpoint is web-only-by-design) | Logout cookie clear |
| core-only | GET | /api/v1/call-forwarding/by-dedicated | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding-lookup.ts:61` | system-auth | none (query: `voxpopNumber`) | `{ success: true, data: { uid } }` | PR-E3. System-auth lookup for paid-tier dedicated number → uid resolution. |
| core-only | GET | /api/v1/call-forwarding/by-phone | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding-lookup.ts:45` | system-auth | none (query: `phoneNumber`) | `{ success: true, data: { uid } }` | PR-E3. System-auth lookup used by apps/telephony SIP routing to resolve a free-tier inbound number to a uid. |
| core-only | GET | /api/v1/call-forwarding/by-uid/[uid] | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding-lookup.ts:77` | system-auth | none | `{ success: true, data: CallForwardingConfig }` | PR-E3. System-auth read of a specific user's config — used by the SIP verify-callback flow which has no user bearer. |
| core-only | PATCH | /api/v1/call-forwarding/by-uid/[uid] | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding-lookup.ts:91` | system-auth | `CallForwardingConfigUpdateSchema` | `{ success: true, data: CallForwardingConfig }` | PR-E3. System-auth verification-state update — used by SIP verify-callback flow. |
| web-only-by-design | POST | /api/v1/csp-report | `apps/web/src/app/api/v1/csp-report/route.ts` | — | webhook (browser) | CSP report JSON | 204 | Browser-origin coupled. See `memory/project_browser_origin_endpoints_stay.md` |
| core-only | POST | /api/v1/notifications/disable-token | — | `apps/core-api/src/adapters/inbound/rest/notifications.ts:48` | bearer-required | `FcmTokenRequestSchema` | `{ success: true, data: null }` | PR-F3a. Idempotent FCM token removal via arrayRemove. |
| core-only | POST | /api/v1/notifications/register-token | — | `apps/core-api/src/adapters/inbound/rest/notifications.ts:26` | bearer-required | `FcmTokenRequestSchema` | `{ success: true, data: null }` | PR-F3a. Idempotent FCM token registration via arrayUnion. |
| core-only | POST | /api/v1/organizations | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:220` | bearer-required | `CreateOrgRequestSchema` | `{ success: true, data: OrganizationView }` | apps/web parity deleted in PR-A; slug uniqueness vs orgs + user handles |
| core-only | GET | /api/v1/organizations/[orgId] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:185` | bearer-required | none | `{ success: true, data: OrganizationView }` | apps/web parity deleted in PR-A; membership required |
| core-only | PATCH | /api/v1/organizations/[orgId] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:259` | bearer-required | `UpdateOrgRequestSchema` | `{ success: true, data: OrganizationView }` | apps/web parity deleted in PR-A; admin+ only; slug rename collision-checked |
| core-only | POST | /api/v1/organizations/[orgId]/invites | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:407` | bearer-required | `CreateOrgInviteRequestSchema` | `{ success: true, data: InviteView }` | apps/web parity deleted in PR-A; admin+ only; 7-day expiry |
| core-only | POST | /api/v1/organizations/[orgId]/invites/[inviteId] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:450` | bearer-required | none | `{ success: true, data: MemberView }` | apps/web parity deleted in PR-A; accept invite |
| core-only | GET | /api/v1/organizations/[orgId]/members | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:113` | bearer-required | none | `{ success: true, data: MemberView[] }` | apps/web parity deleted in PR-A; no pagination |
| core-only | POST | /api/v1/organizations/[orgId]/members | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:305` | bearer-required | `AddMemberSchema` | `{ success: true, data: MemberView }` | apps/web parity deleted in PR-A; admin+ direct-add (invite-less) |
| core-only | PATCH | /api/v1/organizations/[orgId]/members/[userId] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:345` | bearer-required | `UpdateMemberRoleRequestSchema` | `{ success: true, data: null }` | apps/web parity deleted in PR-A; admin+ only; owner role unchangeable |
| core-only | DELETE | /api/v1/organizations/[orgId]/members/[userId] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:381` | bearer-required | none | `{ success: true, data: null }` | apps/web parity deleted in PR-A; self-leave allowed; owner unremovable |
| core-only | GET | /api/v1/organizations/[orgId]/prompts | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:139` | bearer-required | `PromptsQuerySchema` | `{ success: true, data: { items: PromptView[], nextCursor } }` | apps/web parity deleted in PR-A; cursor pagination |
| core-only | GET | /api/v1/organizations/slug/[slug] | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:95` | bearer-optional | none | `{ success: true, data: OrganizationView }` | apps/web parity deleted in PR-A; `currentUserRole` reflects viewer membership |
| core-only | GET | /api/v1/organizations/slug/[slug]/profile | — | `apps/core-api/src/adapters/inbound/rest/organizations.ts:77` | public | none | `{ success: true, data: { org, prompts, rssSummary? } }` | apps/web parity deleted in PR-A; public org-profile page payload |
| core-only | GET | /api/v1/people | — | `apps/core-api/src/adapters/inbound/rest/people.ts:50` | bearer-required | none | `{ success: true, data: { repliers, enrichedRepliers, promptsWithReplies } }` | PR-F2. Full People-tab composite. Replies projected through `toReplyViewPublic`. |
| core-only | GET | /api/v1/people/list | — | `apps/core-api/src/adapters/inbound/rest/people.ts:84` | bearer-required | `QuerySchema (orgId?)` | `{ success: true, data: EnrichedReplier[] }` | Lightweight CRM list with optional org context. |
| core-only | GET | /api/v1/people/[handle]/notes | — | `apps/core-api/src/adapters/inbound/rest/people.ts:130` | bearer-required | none | `{ success: true, data: { notes, tags } }` | PR-F3a. Per-viewer CRM notes/tags lookup. Empty defaults (no 404) when no entry exists. |
| core-only | POST | /api/v1/people/[handle]/notes | — | `apps/core-api/src/adapters/inbound/rest/people.ts:151` | bearer-required | `NotesUpdateSchema` (notes ≤10K; tags ≤50 entries ≤64 chars each) | `{ success: true, data: null }` | PR-F3a. Merge-write — partial updates don't clobber the other field. |
| core-only | GET | /api/v1/people/[handle]/replies | — | `apps/core-api/src/adapters/inbound/rest/people.ts:105` | bearer-required | none | `{ success: true, data: { replies: ReplyViewPublic[], promptTitles } }` | PR-F2. CRM person-detail feed. Replies projected through `toReplyViewPublic`. |
| core-only | GET | /api/v1/prompts | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:60` | bearer-required | `ListQuerySchema` | `{ success: true, data: { items: PromptView[], nextCursor } }` | Viewer's prompts, cursor-paginated |
| core-only | POST | /api/v1/prompts | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:123` | bearer-required | `CreatePromptRequestSchema` | `{ success: true, data: { promptId } }` | Accepts JSON or multipart; `Idempotency-Key` on core-api |
| core-only | GET | /api/v1/prompts/[promptId] | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:99` | bearer-optional | none | `{ success: true, data: PromptView \| PromptViewPublic }` | Owner-aware projection |
| core-only | DELETE | /api/v1/prompts/[promptId] | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:246` | bearer-required | none | `{ success: true, data: null }` | Soft-delete via status |
| core-only | POST | /api/v1/prompts/[promptId]/read | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:274` | bearer-required | none | `{ success: true, data: null }` | Mark all visible replies as read |
| core-only | GET | /api/v1/prompts/[promptId]/replies | — | `apps/core-api/src/adapters/inbound/rest/prompts-replies.ts:38` | bearer-optional | `QuerySchema (includeArchived?)` | `{ success: true, data: ReplyView[] \| ReplyViewPublic[] }` | Owner-aware projection |
| core-only | PATCH | /api/v1/prompts/[promptId]/status | — | `apps/core-api/src/adapters/inbound/rest/prompts.ts:206` | bearer-required | `StatusUpdateSchema` | `{ success: true, data: null }` | Owner or org-member |
| core-only | GET | /api/v1/prompts/public/[handle]/[promptId] | — | `apps/core-api/src/adapters/inbound/rest/prompts-public.ts:25` | public | none | `{ success: true, data: { user, prompt } }` | Legacy mobile endpoint; deprecation gated on mobile rearchitecture (see `memory/project_mobile_rearchitecture.md`) |
| core-only | GET | /api/v1/replies | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:81` | bearer-optional | `ListQuerySchema (promptId)` | `{ success: true, data: ReplyViewPublic[] }` | Owner-aware via `getAuthenticatedUid`; private-prompt visibility flagged in PR #364 Gemini review |
| core-only | POST | /api/v1/replies | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:196` | bearer-required | `CreateReplyRequestSchema` | `{ success: true, data: ReplyViewPublic \| null }` | `audioUrl` XOR `pendingUploadId` |
| core-only | GET | /api/v1/replies/[replyId] | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:154` | bearer-required | none | `{ success: true, data: ReplyViewPublic }` | Single-reply lookup; deep-link recovery in the Replies tab. Visibility gates mirror `GET /api/v1/replies` (owner-aware). |
| core-only | POST | /api/v1/replies/[replyId]/read | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:297` | bearer-required | none | `{ success: true, data: null }` | Idempotent arrayUnion |
| core-only | PATCH | /api/v1/replies/[replyId]/notes | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:361` | bearer-required | `NoteSchema` | `{ success: true, data: null }` | Owner-only |
| core-only | PATCH | /api/v1/replies/[replyId]/status | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:267` | bearer-required | `UpdateReplyStatusRequestSchema` | `{ success: true, data: null }` | Owner-only |
| core-only | POST | /api/v1/replies/bulk-action | — | `apps/core-api/src/adapters/inbound/rest/replies.ts:367` | bearer-required | `BulkReplyActionRequestSchema` | `{ success: true, data: null }` | markRead / archive / delete / restore |
| core-only | GET | /api/v1/replies/feed | — | `apps/core-api/src/adapters/inbound/rest/replies-feed.ts:46` | bearer-required | `QuerySchema (limit, cursor, promptId?, status?, readStatus?, dateFrom?, dateTo?)` | `{ success: true, data: { items: ReplyViewPublic[], nextCursor } }` | Cross-prompt cursor-paginated feed. Supersedes the retired `/api/v1/inbox` endpoint. |
| core-only | GET | /api/v1/replies/search | — | `apps/core-api/src/adapters/inbound/rest/replies-search.ts:52` | bearer-required | `QuerySchema (q ≥ 2)` | `{ success: true, data: { items: ReplyViewPublic[], query } }` | Full-text + filters |
| core-only | GET | /api/v1/resolve/[handle] | — | `apps/core-api/src/adapters/inbound/rest/resolve.ts:26` | public | none | `{ success: true, data: HandleResolution \| null }` | User-or-org resolution |
| core-only | POST | /api/v1/rss/parse | — | `apps/core-api/src/adapters/inbound/rest/rss-parse.ts:36` | public | `ParseSchema` | `{ success: true, data: RssSummary }` | Consolidates the legacy `/api/v1/onboarding/import-rss` and `/api/v1/utils/parse-rss` endpoints into one rename. Migrated to the envelope in Phase 1d. |
| core-only | POST | /api/v1/system/rate-limit/check | — | `apps/core-api/src/adapters/inbound/rest/rate-limit-check.ts:67` | system-auth | `{key, limit, windowMs, message?}` | `{ success: true, data: { allowed: true } }` or 429 with `{ success: false, error: { message, code: 'RATE_LIMITED' }, requestId }` | PR-F3b stage 1. Apps/web's rate-limit shim calls this instead of touching Firestore directly via firebase-admin. Wraps `checkRateLimit` from the rate-limit middleware so behavior matches the in-process path exactly. |
| core-only | POST | /api/v1/system/replies | — | `apps/core-api/src/adapters/inbound/rest/system-replies.ts:40` | system-auth | `{authorUid, promptId, audioUrl}` | `{ success: true, data: ReplyViewPublic \| null }` | PR-E3. System-auth reply creation for sibling services (apps/telephony) that have resolved a uid out-of-band but lack a user bearer. Mirrors `POST /api/v1/replies` internally. |
| core-only | GET | /api/v1/users | — | `apps/core-api/src/adapters/inbound/rest/users.ts:39` | public | `ListQuerySchema` | `{ success: true, data: { items: PublicProfileDto[], nextCursor } }` | Public user discovery |
| core-only | GET | /api/v1/users/[handle] | — | `apps/core-api/src/adapters/inbound/rest/users.ts:119` | bearer-optional | none | `{ success: true, data: UserProfile \| ProfileViewBasic }` | Owner-aware projection |
| core-only | GET | /api/v1/users/[handle]/profile | — | `apps/core-api/src/adapters/inbound/rest/users-profile.ts:25` | public | none | `{ success: true, data: { profile, prompts, repliers } }` | Public user-profile page payload |
| core-only | GET | /api/v1/users/[handle]/prompts | — | `apps/core-api/src/adapters/inbound/rest/users-prompts.ts:38` | bearer-optional | `QuerySchema` | `{ success: true, data: { items: PromptView[], nextCursor } }` | Owner sees live + archived; others see live only |
| core-only | POST | /api/v1/users/badges/read | — | `apps/core-api/src/adapters/inbound/rest/users-actions.ts:81` | bearer-required | `BadgeResetRequestSchema` | `{ success: true, data: null }` | apps/web parity deleted in PR-B; reset newReplier / unreadReply counters |
| core-only | GET | /api/v1/users/handles | — | `apps/core-api/src/adapters/inbound/rest/users.ts:107` | public | none | `{ success: true, data: string[] }` | Sitemap enumeration. Renamed from legacy `/api/v1/handles` to fold under `/users/*`. |
| core-only | GET | /api/v1/users/me | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:44` | bearer-required | none | `{ success: true, data: UserProfile }` | Full PII; on the envelope post-Phase-1c. |
| core-only | PATCH | /api/v1/users/me | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:53` | bearer-required | `UpdateUserSchema` | `{ success: true, data: null }` | Transactional handle-swap; the `updates` echo was dropped in envelope Phase 1c. |
| core-only | GET | /api/v1/users/me/call-forwarding | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding.ts:42` | bearer-required | none | `{ success: true, data: CallForwardingConfig }` | PR-E1. Internal data-layer read of the viewer's config; called by apps/telephony, not by the dashboard. User-facing GET is on telephony at `/users/me/call-forwarding`. |
| core-only | POST | /api/v1/users/me/call-forwarding | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding.ts:62` | bearer-required | `CallForwardingConfigInputSchema` | `{ success: true, data: CallForwardingConfig }` | PR-E1. Internal create-or-replace; apps/telephony POSTs the already-Twilio-resolved config here. No user-facing equivalent on core-api (dashboard hits telephony). |
| core-only | PATCH | /api/v1/users/me/call-forwarding | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding.ts:93` | bearer-required | `CallForwardingConfigUpdateSchema` (partial) | `{ success: true, data: CallForwardingConfig }` | PR-E1. Internal data-layer partial update of the viewer's config — bearer-required, so usable only with a user session in scope. Async IVR webhooks (which have no user bearer) use the system-auth `PATCH /api/v1/call-forwarding/by-uid/[uid]` row above instead. |
| core-only | DELETE | /api/v1/users/me/call-forwarding | — | `apps/core-api/src/adapters/inbound/rest/call-forwarding.ts:127` | bearer-required | none | `{ success: true, data: null }` | PR-E1. Internal data-layer delete; called by apps/telephony after Twilio number release. |
| core-only | POST | /api/v1/users/me/delete | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:315` | bearer-required | `DeleteSchema` (literal `confirm: true`) | `{ success: true, data: null }` | Soft-delete; revokes refresh tokens; releases handle. The human-readable `message` was dropped in envelope Phase 1c (toast text is built client-side). |
| core-only | POST | /api/v1/users/me/handle | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:181` | bearer-required | `ClaimHandleSchema` | `{ success: true, data: { handle, domain } }` | Transactional handle reservation + default-org join. Renamed from legacy `/api/v1/handles/claim` to fold under `/users/me/*`. |
| core-only | GET | /api/v1/users/me/handle/available | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:146` | bearer-required | none (query: `candidate`) | `{ success: true, data: { available, reason?, owned? } }` | Availability check during signup/profile edit. Renamed from legacy `/api/v1/handles/check` to fold under `/users/me/*`. |
| core-only | GET | /api/v1/users/me/organizations | — | `apps/core-api/src/adapters/inbound/rest/users-me.ts:103` | bearer-required | none | `{ success: true, data: OrganizationView[] }` | apps/web parity deleted in PR-B; hydrated orgs list |
| core-only | POST | /api/v1/users/switch-org | — | `apps/core-api/src/adapters/inbound/rest/users-actions.ts:26` | bearer-required | `SwitchOrgRequestSchema` | `{ success: true, data: { currentOrg, orgs } }` | apps/web parity deleted in PR-B; re-denormalizes orgs claim map. Called from the browser by OrgContextSwitcher.tsx via authenticatedApi → cross-origin to core-api (requires NEXT_PUBLIC_CORE_API_BASE_URL set) |
| telephony-only | GET | /users/me/call-forwarding | — | `apps/telephony/src/adapters/inbound/rest/call-forwarding.ts:54` | bearer-required (telephony pass-through) | none | `{ success: true, data: CallForwardingConfig }` | PR-E4. Mobile + dashboard call telephony directly. Telephony reads from core-api's data endpoint. |
| telephony-only | POST | /users/me/call-forwarding | — | `apps/telephony/src/adapters/inbound/rest/call-forwarding.ts:63` | bearer-required (telephony pass-through) | `{uid, phoneNumber, tier}` | `{ success: true, data: { config, instructions } }` | PR-E4. Telephony orchestrates Twilio + persists via core-api. `uid` is passed explicitly because telephony can't extract it from the bearer locally (no firebase-admin); the bearer is forwarded to core-api which validates it. See file header in `apps/telephony/src/adapters/inbound/rest/call-forwarding.ts` for the rationale. |
| telephony-only | DELETE | /users/me/call-forwarding | — | `apps/telephony/src/adapters/inbound/rest/call-forwarding.ts:99` | bearer-required (telephony pass-through) | none | 204 No Content (envelope carve-out — no body) | PR-E4. Telephony releases the Twilio number then deletes via core-api. |
| telephony-only | POST | /users/me/call-forwarding/verify | — | `apps/telephony/src/adapters/inbound/rest/call-forwarding.ts:105` | bearer-required (telephony pass-through) | `{uid}` | `{ success: true, data: { status: 'verifying', message } }` | PR-E4. Telephony places the Twilio verification call. `uid` in body for the same reason as POST above (telephony has no firebase-admin). No core-api counterpart — verify state is persisted via the system-auth PATCH `/api/v1/call-forwarding/by-uid/[uid]` row above. |
| telephony-only | GET | /users/me/phone-lookup | — | `apps/telephony/src/adapters/inbound/rest/phone-lookup.ts:19` | bearer-required (telephony pass-through) | none (query: `phone`) | `{ success: true, data: { lineType, carrier } }` | PR-E4. Telephony calls Twilio Lookup v2 directly. No core-api counterpart — pure Twilio passthrough. |
| telephony-only | POST | /webhooks/sip | — | `apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts:36` | webhook (Twilio); system-auth (PR-E3 proxy retired) | `FormData` | `text/xml` (TwiML) | PR-E4. Twilio webhook URL re-pointed at telephony directly. Twilio signature verification deferred (was never in place pre-PR-E3 either). |
| telephony-only | POST | /webhooks/sip/handle-input | — | `apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts:57` | webhook (Twilio); system-auth | `FormData` | `text/xml` (TwiML) | PR-E4. |
| telephony-only | POST | /webhooks/sip/record | — | `apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts:76` | webhook (Twilio); system-auth | `FormData` | `text/xml` (TwiML) | PR-E4. |
| telephony-only | POST | /webhooks/sip/verify-callback | — | `apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts:97` | webhook (Twilio, query `uid`); system-auth | `FormData` | `text/xml` (TwiML) | PR-E4. Telephony resolves the uid via system-auth `/api/v1/call-forwarding/by-uid/:uid` lookup. |

## Summary by status

| status | count | comment |
| :-- | --: | :-- |
| `core-only` | 64 | Default for `/api/v1/*` post-retirement of the apps/web mirror surface. The post-Phase-5 sweep flipped every remaining `parity` row to `core-only` once verified that the apps/web counterpart no longer exists. Includes 4 newly-tracked rows: `GET /api/v1/replies/[replyId]` (was previously omitted), and `GET / POST / DELETE /api/v1/users/me/call-forwarding` (internal data-layer endpoints called by apps/telephony, paired with the existing PATCH). PR-F3b stage 1 added `POST /api/v1/system/rate-limit/check`. |
| `telephony-only` | 9 | PR-E4: call-forwarding GET/POST/DELETE/verify + phone-lookup + 4 SIP webhooks (root, handle-input, record, verify-callback). Mobile + dashboard hit telephony directly; Twilio webhook URLs re-pointed in the console. |
| `web-only-deferred` | 4 | Atproto OAuth — reclassified 2026-04-26, port deferred but not by-design-permanent. |
| `web-only-by-design` | 3 | Auth/session (POST + DELETE) and csp-report. PR-E3 retired the IVR + SIP webhook entries here. |
| `parity` | 0 | Reserved for transitional dual-home rows; currently empty post-retirement. |
| `gap` | 0 | Reserved; currently empty. |
| **total** | **80** | 79 post the post-Phase-5 sweep; +1 for `POST /api/v1/system/rate-limit/check` (PR-F3b stage 1, this PR). Pre-sweep was 76. |

## Audit findings worth surfacing

1. ~~**`core-only` POST `/replies/[replyId]/notes`** verb alias~~ — REMOVED 2026-04-26 (PR after #366/#367). Only PATCH remains at `apps/core-api/src/adapters/inbound/rest/replies.ts:361`, matching apps/web's parity. The `core-only` row is gone from the table.

2. **GET `/api/v1/replies` private-prompt visibility** — apps/web side fixed in PR #367 (commit `c9d45d5`). core-api's gate at `apps/core-api/src/adapters/inbound/rest/replies.ts:81` was already correct. Both backends now 404 non-owners on private prompts. Originally flagged by Gemini on PR #364.

3. **Atproto reclassification** — these were originally tagged `web-only-by-design` in `memory/project_browser_origin_endpoints_stay.md`, but Brad reclassified 2026-04-26: should eventually move to core-api. Status `web-only-deferred` reflects this, not a permanent design.

4. **Post-apps/web retirement sweep (this refresh)** — the apps/web `/api/v1/*` surface is down to 3 routes (`auth/session`, `atproto/*`, `csp-report`). Every other `parity` row had its apps/web counterpart deleted across PR-A through PR-F3a but the ledger kept the rows marked `parity` with stale file references. This sweep:
   - Flipped 33 `parity` rows to `core-only` after verifying their apps/web counterparts are gone.
   - Corrected 4 rows that referenced `apps/core-api/src/routes/*` (a directory that doesn't exist) — all live under `apps/core-api/src/adapters/inbound/rest/*`.
   - Consolidated path renames: `/api/v1/inbox` → `/api/v1/replies/feed`; `/api/v1/handles/*` → `/api/v1/users/{handles, me/handle, me/handle/available}`; `/api/v1/onboarding/import-rss` + `/api/v1/utils/parse-rss` (two rows) → single `/api/v1/rss/parse`; `/api/v1/uploads/{audio, pending}` → `/api/v1/audio/{upload, upload-pending}`.
   - Added 4 previously-untracked endpoints: `GET /api/v1/replies/[replyId]` and the three internal data-layer rows for `/api/v1/users/me/call-forwarding` (paired with the existing PATCH).
   - Updated the carve-out list in the envelope-contract section: `GET /api/v1/users/me` is now on the envelope (post-Phase-1c migration), and so is `POST /api/v1/audio/upload` — both removed from the carve-out list. `POST /api/v1/audio/upload-pending` remains as the one residual carve-out.

   Net row count change: 76 → 79 (−1 from the rss consolidation, +4 from newly-tracked endpoints).

## Not yet captured

- **Client-side callers** of `/api/v1/*` from apps/web's browser bundle still hit apps/web's local handlers (relative URLs) for the 3 surviving apps/web routes. The transport-flip decision for the cross-origin paths is its own work item; this ledger tracks server-side parity only.
- **Functions** under `functions/` are not in this ledger (different runtime, different deployment).
