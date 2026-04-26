# `/api/v1/*` Ledger — apps/web ↔ apps/core-api

**Status:** built 2026-04-26 from a method-by-method audit of both backends. **72 unique `(method, path)` pairs.** This is the canonical inventory; the `port-route-to-core-api` skill (Step 0) requires every port to verify the row here before any code is written.

## Why this exists

Phase 4a's port plan organized work by "batches" (A1: user reads, A2: reply reads, …). The "22 endpoints ported across batches A1–A7" headline turned out to be a count of *routes/PRs*, not method handlers — and the actual gap (~15 endpoints missed) only surfaced when the transport flip caused the dashboard to crash on `/api/v1/people/list`. The lesson: track at the `(method, path)` level, not the batch level. See `memory/feedback_port_audit_method_level.md`.

## How to use this file

- **Adding a new endpoint:** add it to apps/core-api first (see `port-route-to-core-api` skill). Then add a row here with `status: parity` (or `core-only` if it has no apps/web counterpart and never will).
- **Porting an existing endpoint:** find the row, ensure `status: gap`, port it, flip `status` to `parity` in the same PR.
- **Removing an endpoint from apps/web** (post audit cleanup): change `status` accordingly (`core-only` if it stays on core-api; remove the row if it's deleted from both).
- **Spot-check before merging port PRs:** grep the file mentioned in the row to confirm the export still exists.

## Status legend

- **`parity`** — both apps/web and core-api serve this `(method, path)`. apps/web is the "old home" being deprecated; core-api is the source of truth post-flip.
- **`web-only-by-design`** — intentionally never ported. Auth/session, csp-report, IVR (Twilio call-forwarding + phone-lookup), SIP webhooks. See `memory/project_browser_origin_endpoints_stay.md`, `memory/project_ivr_stays_hosted.md`.
- **`web-only-deferred`** — port deferred but not by-design-permanent. Currently: atproto OAuth endpoints, reclassified 2026-04-26. See `memory/project_browser_origin_endpoints_stay.md` § "atproto endpoints reclassified".
- **`core-only`** — only apps/core-api serves it (e.g. verb aliases added during the port that apps/web never had). Should be rare; flag in notes.
- **`gap`** — apps/web has it, core-api does not. **Zero `gap` rows is the bar for declaring the migration "complete"** beyond the current re-flip baseline. As of 2026-04-26 the dashboard runs on core-api with **0 gaps** in the parity rows.

## Ledger

Sorted by `path`, then `method`.

| status | method | path | apps/web file | core-api file | auth | request schema | response shape | notes |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| web-only-deferred | GET | /api/v1/atproto/callback | `apps/web/src/app/api/v1/atproto/callback/route.ts:14` | — | public | none | 302 redirect to `/settings?atproto=...` | OAuth callback from PDS. See `memory/project_browser_origin_endpoints_stay.md` |
| web-only-deferred | GET | /api/v1/atproto/client-metadata.json | `apps/web/src/app/api/v1/atproto/client-metadata.json/route.ts:13` | — | public | none | OAuth client metadata JSON | Consumed by PDS during authorization |
| web-only-deferred | POST | /api/v1/atproto/authorize | `apps/web/src/app/api/v1/atproto/authorize/route.ts:18` | — | bearer-required | `{ handle }` | `{ url }` | Initiates AT Proto OAuth flow |
| web-only-deferred | POST | /api/v1/atproto/disconnect | `apps/web/src/app/api/v1/atproto/disconnect/route.ts:13` | — | bearer-required | none | `{ success: true }` | Removes AT Protocol identity from user profile |
| parity | GET | /api/v1/audio | `apps/web/src/app/api/v1/audio/route.ts:94` | `apps/core-api/src/routes/audio.ts:43` | public | none (query: `url`) | 302 redirect to signed GCS URL | Audio proxy for `<audio src>`; phase 1 of signed-URL migration |
| web-only-by-design | POST | /api/v1/auth/session | `apps/web/src/app/api/v1/auth/session/route.ts:15` | — | cookie | none | `{ status: 'success' }` | Next.js session cookie management (per-origin). Stays on apps/web permanently |
| web-only-by-design | DELETE | /api/v1/auth/session | `apps/web/src/app/api/v1/auth/session/route.ts:35` | — | cookie | none | `{ status: 'success' }` | Logout cookie clear |
| web-only-by-design | POST | /api/v1/csp-report | `apps/web/src/app/api/v1/csp-report/route.ts` | — | webhook (browser) | CSP report JSON | 204 | Browser-origin coupled. See `memory/project_browser_origin_endpoints_stay.md` |
| parity | GET | /api/v1/handles | `apps/web/src/app/api/v1/handles/route.ts:15` | `apps/core-api/src/routes/handles.ts:46` | public | none | `{ success: true, data: string[] }` | Sitemap enumeration |
| parity | GET | /api/v1/handles/check | `apps/web/src/app/api/v1/handles/check/route.ts:11` | `apps/core-api/src/routes/handles.ts:212` | bearer-required | none (query: `handle`) | `{ available, reason?, owned? }` | Availability check during signup/profile edit |
| parity | POST | /api/v1/handles/claim | `apps/web/src/app/api/v1/handles/claim/route.ts:20` | `apps/core-api/src/routes/handles.ts:74` | bearer-required | `ClaimHandleSchema` | `{ success: true, handle, domain }` | Transactional handle reservation + default-org join |
| parity | GET | /api/v1/inbox | `apps/web/src/app/api/v1/inbox/route.ts:16` | `apps/core-api/src/routes/inbox.ts:27` | bearer-required | none (query: `includeArchived`) | `{ replies: ReplyViewPublic[] }` | Flat list of replies to viewer's prompts |
| parity | POST | /api/v1/notifications/disable-token | `apps/web/src/app/api/v1/notifications/disable-token/route.ts:9` | `apps/core-api/src/routes/notifications.ts:75` | bearer-required | `FcmTokenRequestSchema` | `{ success: true }` | Idempotent FCM token removal |
| parity | POST | /api/v1/notifications/register-token | `apps/web/src/app/api/v1/notifications/register-token/route.ts:9` | `apps/core-api/src/routes/notifications.ts:42` | bearer-required | `FcmTokenRequestSchema` | `{ success: true }` | Idempotent FCM token registration |
| parity | POST | /api/v1/onboarding/import-rss | `apps/web/src/app/api/v1/onboarding/import-rss/route.ts:18` | `apps/core-api/src/routes/onboarding.ts:21` | bearer-required | `ImportRssSchema` | `{ success: true, data: { ..., items[3] } }` | Onboarding RSS preview |
| parity | POST | /api/v1/organizations | `apps/web/src/app/api/v1/organizations/route.ts:23` | `apps/core-api/src/routes/organizations.ts:134` | bearer-required | `CreateOrgRequestSchema` | `{ success: true, data: OrganizationView }` | Slug uniqueness vs orgs + user handles |
| parity | GET | /api/v1/organizations/[orgId] | `apps/web/src/app/api/v1/organizations/[orgId]/route.ts:13` | `apps/core-api/src/routes/organizations.ts:45` | bearer-required | none | `{ success: true, data: OrganizationView }` | Membership required |
| parity | PATCH | /api/v1/organizations/[orgId] | `apps/web/src/app/api/v1/organizations/[orgId]/route.ts:28` | `apps/core-api/src/routes/organizations.ts:205` | bearer-required | `UpdateOrgRequestSchema` | `{ success: true, data: OrganizationView }` | Admin+ only; slug rename collision-checked |
| parity | POST | /api/v1/organizations/[orgId]/invites | `apps/web/src/app/api/v1/organizations/[orgId]/invites/route.ts:14` | `apps/core-api/src/routes/organizations.ts:279` | bearer-required | `CreateOrgInviteRequestSchema` | `{ success: true, data: InviteView }` | Admin+ only; 7-day expiry |
| parity | POST | /api/v1/organizations/[orgId]/invites/[inviteId] | `apps/web/src/app/api/v1/organizations/[orgId]/invites/[inviteId]/route.ts:12` | `apps/core-api/src/routes/organizations.ts:335` | bearer-required | none | `{ success: true, data: MemberView }` | Accept invite |
| parity | GET | /api/v1/organizations/[orgId]/members | `apps/web/src/app/api/v1/organizations/[orgId]/members/route.ts:18` | `apps/core-api/src/routes/organizations.ts:72` | bearer-required | none | `{ success: true, data: MemberView[] }` | No pagination |
| parity | POST | /api/v1/organizations/[orgId]/members | `apps/web/src/app/api/v1/organizations/[orgId]/members/route.ts:31` | `apps/core-api/src/routes/organizations.ts:361` | bearer-required | `AddMemberSchema` | `{ success: true, data: MemberView }` | Admin+ direct-add (invite-less) |
| parity | PATCH | /api/v1/organizations/[orgId]/members/[userId] | `apps/web/src/app/api/v1/organizations/[orgId]/members/[userId]/route.ts:13` | `apps/core-api/src/routes/organizations.ts:400` | bearer-required | `UpdateMemberRoleRequestSchema` | `{ success: true }` | Admin+ only; owner role unchangeable |
| parity | DELETE | /api/v1/organizations/[orgId]/members/[userId] | `apps/web/src/app/api/v1/organizations/[orgId]/members/[userId]/route.ts:32` | `apps/core-api/src/routes/organizations.ts:448` | bearer-required | none | `{ success: true }` | Self-leave allowed; owner unremovable |
| parity | GET | /api/v1/organizations/[orgId]/prompts | `apps/web/src/app/api/v1/organizations/[orgId]/prompts/route.ts:35` | `apps/core-api/src/routes/organizations.ts:86` | bearer-required | `PromptsQuerySchema` | `{ success: true, data: PromptView[], nextCursor }` | Cursor pagination |
| parity | GET | /api/v1/organizations/slug/[slug] | `apps/web/src/app/api/v1/organizations/slug/[slug]/route.ts:17` | `apps/core-api/src/routes/organizations-slug.ts:26` | bearer-optional | none | `{ success: true, data: OrganizationView }` | `currentUserRole` reflects viewer membership |
| parity | GET | /api/v1/organizations/slug/[slug]/profile | `apps/web/src/app/api/v1/organizations/slug/[slug]/profile/route.ts:17` | `apps/core-api/src/routes/organizations-slug-profile.ts:19` | public | none | `{ success: true, data: { org, prompts, rssSummary? } }` | Public org-profile page payload |
| parity | GET | /api/v1/people | `apps/web/src/app/api/v1/people/route.ts:9` | `apps/core-api/src/routes/people.ts:39` | bearer-required | none | `{ repliers, enrichedRepliers, promptsWithReplies }` | CRM dashboard data |
| parity | GET | /api/v1/people/list | `apps/web/src/app/api/v1/people/list/route.ts:26` | `apps/core-api/src/routes/people-list.ts:36` | bearer-required | `QuerySchema (orgId?)` | `{ success: true, data: EnrichedReplier[] }` | Lightweight CRM list with optional org context |
| parity | GET | /api/v1/people/[handle]/notes | `apps/web/src/app/api/v1/people/[handle]/notes/route.ts:11` | `apps/core-api/src/routes/people.ts:67` | bearer-required | none | `{ notes, tags }` | Per-viewer CRM notes/tags |
| parity | POST | /api/v1/people/[handle]/notes | `apps/web/src/app/api/v1/people/[handle]/notes/route.ts:32` | `apps/core-api/src/routes/people.ts:98` | bearer-required | `NotesUpdateSchema` (lax) | `{ success: true }` | Update CRM notes/tags |
| parity | GET | /api/v1/people/[handle]/replies | `apps/web/src/app/api/v1/people/[handle]/replies/route.ts:13` | `apps/core-api/src/routes/people-replies.ts:26` | bearer-required | none | `{ replies: ReplyViewPublic[], promptTitles }` | CRM person-detail feed |
| parity | GET | /api/v1/prompts | `apps/web/src/app/api/v1/prompts/route.ts:16` | `apps/core-api/src/routes/prompts.ts:58` | bearer-required | `ListQuerySchema` | `{ success: true, data: PromptView[], nextCursor }` | Viewer's prompts, cursor-paginated |
| parity | POST | /api/v1/prompts | `apps/web/src/app/api/v1/prompts/route.ts:35` | `apps/core-api/src/routes/prompts.ts:119` | bearer-required | `CreatePromptRequestSchema` | `{ success: true, promptId }` | Accepts JSON or multipart; `Idempotency-Key` on core-api |
| parity | GET | /api/v1/prompts/[promptId] | `apps/web/src/app/api/v1/prompts/[promptId]/route.ts:29` | `apps/core-api/src/routes/prompts.ts:95` | bearer-optional | none | `{ success: true, data: PromptView \| PromptViewPublic }` | Owner-aware projection |
| parity | DELETE | /api/v1/prompts/[promptId] | `apps/web/src/app/api/v1/prompts/[promptId]/route.ts:63` | `apps/core-api/src/routes/prompts.ts:293` | bearer-required | none | `{ success: true, message }` | Soft-delete via status |
| parity | GET | /api/v1/prompts/[promptId]/replies | `apps/web/src/app/api/v1/prompts/[promptId]/replies/route.ts:39` | `apps/core-api/src/routes/prompts-replies.ts:37` | bearer-optional | `QuerySchema (includeArchived?)` | `{ success: true, data: ReplyView[] \| ReplyViewPublic[] }` | Owner-aware projection |
| parity | POST | /api/v1/prompts/[promptId]/read | `apps/web/src/app/api/v1/prompts/[promptId]/read/route.ts:8` | `apps/core-api/src/routes/prompts.ts:332` | bearer-required | none | `{ success: true }` | Mark all visible replies as read |
| parity | PATCH | /api/v1/prompts/[promptId]/status | `apps/web/src/app/api/v1/prompts/[promptId]/status/route.ts:10` | `apps/core-api/src/routes/prompts.ts:228` | bearer-required | `StatusUpdateSchema` | `{ success: true, status }` | Owner or org-member |
| parity | GET | /api/v1/prompts/public/[handle]/[promptId] | `apps/web/src/app/api/v1/prompts/public/[handle]/[promptId]/route.ts:14` | `apps/core-api/src/routes/prompts-public.ts:26` | public | none | `{ success: true, data: { user, prompt } }` | Legacy mobile endpoint; deprecation gated on mobile rearchitecture (see `memory/project_mobile_rearchitecture.md`) |
| parity | GET | /api/v1/replies | `apps/web/src/app/api/v1/replies/route.ts:36` | `apps/core-api/src/routes/replies.ts:80` | bearer-optional | `ListQuerySchema (promptId)` | `{ success: true, replies: ReplyViewPublic[] }` | Owner-aware via `getAuthenticatedUid`; private-prompt visibility flagged in PR #364 Gemini review |
| parity | POST | /api/v1/replies | `apps/web/src/app/api/v1/replies/route.ts:84` | `apps/core-api/src/routes/replies.ts:155` | bearer-required | `CreateReplyRequestSchema` | `{ success: true, reply: ReplyViewPublic \| null }` | `audioUrl` XOR `pendingUploadId` |
| parity | POST | /api/v1/replies/bulk-action | `apps/web/src/app/api/v1/replies/bulk-action/route.ts:9` | `apps/core-api/src/routes/replies.ts:388` | bearer-required | `BulkReplyActionRequestSchema` | `{ status: 'success', count }` | markRead / archive / delete / restore |
| parity | GET | /api/v1/replies/search | `apps/web/src/app/api/v1/replies/search/route.ts:9` | `apps/core-api/src/routes/replies-search.ts:51` | bearer-required | `QuerySchema (q ≥ 2)` | `{ replies: ReplyViewPublic[], query }` | Full-text + filters |
| parity | POST | /api/v1/replies/update-author-data | `apps/web/src/app/api/v1/replies/update-author-data/route.ts:16` | `apps/core-api/src/routes/replies.ts:442` | bearer-required | `UpdateAuthorDataRequestSchema` | `{ status: 'success' }` | Owner-only CRM annotations |
| parity | POST | /api/v1/replies/[replyId]/read | `apps/web/src/app/api/v1/replies/[replyId]/read/route.ts:8` | `apps/core-api/src/routes/replies.ts:285` | bearer-required | none | `{ success: true }` | Idempotent arrayUnion |
| parity | PATCH | /api/v1/replies/[replyId]/status | `apps/web/src/app/api/v1/replies/[replyId]/status/route.ts:9` | `apps/core-api/src/routes/replies.ts:243` | bearer-required | `UpdateReplyStatusRequestSchema` | `{ status: 'success' }` | Owner-only |
| parity | PATCH | /api/v1/replies/[replyId]/notes | `apps/web/src/app/api/v1/replies/[replyId]/notes/route.ts:14` | `apps/core-api/src/routes/replies.ts:382` | bearer-required | `NoteSchema` | `{ success: true }` | Owner-only |
| core-only | POST | /api/v1/replies/[replyId]/notes | — | `apps/core-api/src/routes/replies.ts:381` | bearer-required | `NoteSchema` | `{ success: true }` | Verb alias added during port; **no apps/web counterpart, no known caller**. Candidate for removal during the security-gap sweep |
| parity | GET | /api/v1/resolve/[handle] | `apps/web/src/app/api/v1/resolve/[handle]/route.ts:18` | `apps/core-api/src/routes/resolve.ts:26` | public | none | `{ success: true, data: HandleResolution \| null }` | User-or-org resolution |
| parity | POST | /api/v1/uploads/audio | `apps/web/src/app/api/v1/uploads/audio/route.ts:26` | `apps/core-api/src/routes/uploads-audio.ts:45` | bearer-required | `multipart/form-data` | `{ audioUrl }` | 25 MB max; allowed: m4a/mp4/mpeg/webm/ogg/wav |
| parity | POST | /api/v1/uploads/pending | `apps/web/src/app/api/v1/uploads/pending/route.ts:46` | `apps/core-api/src/routes/uploads-pending.ts:43` | public | `multipart/form-data` | `{ pendingId }` | Anonymous embed-redirect; rate-limit `sensitive`; 10-min TTL |
| parity | POST | /api/v1/utils/parse-rss | `apps/web/src/app/api/v1/utils/parse-rss/route.ts:12` | `apps/core-api/src/routes/parse-rss.ts:38` | public | `ParseSchema` | `{ status: 'success', data }` (legacy envelope) | Pre-existing envelope inconsistency preserved for parity |
| parity | GET | /api/v1/users | `apps/web/src/app/api/v1/users/route.ts:13` | `apps/core-api/src/routes/users.ts:38` | public | `ListQuerySchema` | `{ users: PublicProfileDto[], nextCursor? }` | Public user discovery |
| parity | GET | /api/v1/users/[handle] | `apps/web/src/app/api/v1/users/[handle]/route.ts:28` | `apps/core-api/src/routes/users.ts:101` | bearer-optional | none | `{ success: true, data: UserProfile \| ProfileViewBasic }` | Owner-aware projection |
| parity | GET | /api/v1/users/[handle]/profile | `apps/web/src/app/api/v1/users/[handle]/profile/route.ts:20` | `apps/core-api/src/routes/users-profile.ts:26` | public | none | `{ success: true, data: { profile, prompts, repliers } }` | Public user-profile page payload |
| parity | GET | /api/v1/users/[handle]/prompts | `apps/web/src/app/api/v1/users/[handle]/prompts/route.ts:36` | `apps/core-api/src/routes/users-prompts.ts:37` | bearer-optional | `QuerySchema` | `{ success: true, data: PromptView[], nextCursor }` | Owner sees live + archived; others see live only |
| parity | POST | /api/v1/users/badges/read | `apps/web/src/app/api/v1/users/badges/read/route.ts:10` | `apps/core-api/src/routes/users-actions.ts:99` | bearer-required | `BadgeResetRequestSchema` | `{ success: true }` | Reset newReplier / unreadReply counters |
| parity | GET | /api/v1/users/me | `apps/web/src/app/api/v1/users/me/route.ts:66` | `apps/core-api/src/routes/users-me.ts:42` | bearer-required | none | full user profile (no envelope) | Returns PII without `success`/`data` wrapper |
| parity | PATCH | /api/v1/users/me | `apps/web/src/app/api/v1/users/me/route.ts:24` | `apps/core-api/src/routes/users-me.ts:58` | bearer-required | `UpdateUserSchema` | `{ success: true, updates }` | Transactional handle-swap |
| web-only-by-design | GET | /api/v1/users/me/call-forwarding | `apps/web/src/app/api/v1/users/me/call-forwarding/route.ts:15` | — | bearer-required | none | `{ success: true, data: ForwardingConfig }` | IVR (Twilio). See `memory/project_ivr_stays_hosted.md` |
| web-only-by-design | POST | /api/v1/users/me/call-forwarding | `apps/web/src/app/api/v1/users/me/call-forwarding/route.ts:32` | — | bearer-required | `SetupSchema` | `{ success: true, data: { config, instructions } }` | IVR setup — hosted-only |
| web-only-by-design | DELETE | /api/v1/users/me/call-forwarding | `apps/web/src/app/api/v1/users/me/call-forwarding/route.ts:61` | — | bearer-required | none | 204 | IVR teardown — hosted-only |
| web-only-by-design | POST | /api/v1/users/me/call-forwarding/verify | `apps/web/src/app/api/v1/users/me/call-forwarding/verify/route.ts:18` | — | bearer-required | none | `{ success: true, data: { status: 'verifying', message } }` | IVR test call — hosted-only |
| parity | POST | /api/v1/users/me/delete | `apps/web/src/app/api/v1/users/me/delete/route.ts:23` | `apps/core-api/src/routes/users-me.ts:149` | bearer-required | `DeleteSchema` (literal `confirm: true`) | `{ success: true, message }` | Soft-delete; revokes refresh tokens; releases handle |
| parity | GET | /api/v1/users/me/organizations | `apps/web/src/app/api/v1/users/me/organizations/route.ts:16` | `apps/core-api/src/routes/users-me.ts:124` | bearer-required | none | `{ success: true, data: OrganizationView[] }` | Hydrated orgs list |
| web-only-by-design | GET | /api/v1/users/me/phone-lookup | `apps/web/src/app/api/v1/users/me/phone-lookup/route.ts:14` | — | bearer-required | none (query: `phone`) | `{ success: true, data: { lineType, carrier } }` | IVR / Twilio lookup — hosted-only |
| parity | POST | /api/v1/users/switch-org | `apps/web/src/app/api/v1/users/switch-org/route.ts:15` | `apps/core-api/src/routes/users-actions.ts:25` | bearer-required | `SwitchOrgRequestSchema` | `{ success: true, data: { currentOrg, orgs } }` | Re-denormalizes orgs claim map |
| web-only-by-design | POST | /api/v1/webhooks/sip | `apps/web/src/app/api/v1/webhooks/sip/route.ts` | — | webhook (Twilio) | `FormData` | `text/xml` (TwiML) | Inbound call routing — hosted-only |
| web-only-by-design | POST | /api/v1/webhooks/sip/handle-input | `apps/web/src/app/api/v1/webhooks/sip/handle-input/route.ts` | — | webhook (Twilio) | `FormData` | `text/xml` (TwiML) | DTMF input — hosted-only |
| web-only-by-design | POST | /api/v1/webhooks/sip/record | `apps/web/src/app/api/v1/webhooks/sip/record/route.ts` | — | webhook (Twilio) | `FormData` | `text/xml` (TwiML) | Recording-complete — hosted-only |
| web-only-by-design | POST | /api/v1/webhooks/sip/verify-callback | `apps/web/src/app/api/v1/webhooks/sip/verify-callback/route.ts:16` | — | webhook (Twilio, query `uid`) | `FormData` | `text/xml` (TwiML) | Verify-call match — hosted-only |

## Summary by status

| status | count | comment |
| :-- | --: | :-- |
| `parity` | 55 | Both backends serve. Core-api is source of truth post-flip. |
| `web-only-by-design` | 12 | Auth/session, csp-report, IVR (4 call-forwarding + 1 phone-lookup), 4 SIP webhooks. |
| `web-only-deferred` | 4 | Atproto OAuth — reclassified 2026-04-26, port deferred but not by-design-permanent. |
| `core-only` | 1 | POST `/replies/[replyId]/notes` — verb alias added during port; no apps/web counterpart and no known caller. |
| `gap` | 0 | Re-flip baseline as of 2026-04-26. |
| **total** | **72** | |

## Audit findings worth surfacing

1. **`core-only` POST `/replies/[replyId]/notes`** — registered at `apps/core-api/src/routes/replies.ts:381` alongside the PATCH at `:382`, both pointing to `handleNotesUpdate`. Apps/web has only PATCH at `apps/web/src/app/api/v1/replies/[replyId]/notes/route.ts:14`. No client uses POST. Consider removing in the security-gap-sweep follow-up to reduce attack surface.

2. **GET `/api/v1/replies` private-prompt visibility check** — flagged by Gemini on PR #364. Owner-aware projection logic exists; core-api's implementation at `apps/core-api/src/routes/replies.ts:80` returns 404 when the prompt is private and viewer is not owner. apps/web's parity handler at `apps/web/src/app/api/v1/replies/route.ts:36` shares the same logic via `getAuthenticatedUid`. Cross-check during the deeper audit (B-3 sub-goal #4).

3. **Atproto reclassification** — these were originally tagged `web-only-by-design` in `memory/project_browser_origin_endpoints_stay.md`, but Brad reclassified 2026-04-26: should eventually move to core-api. Status `web-only-deferred` reflects this, not a permanent design.

4. **POST verb on `/replies/[replyId]/notes`** is the only new "core-only" surface introduced by the port. All other deltas are explainable by the design rules above.

## Not yet captured

- **Client-side callers** of `/api/v1/*` from apps/web's browser bundle still hit apps/web's local handlers (relative URLs). 5 such flows identified in `memory/project_migration_current_state.md` § "TODO after re-flip is done" sub-goal #6. The transport-flip decision for those flows is its own work item; this ledger tracks server-side parity only.
- **Functions** under `functions/` are not in this ledger (different runtime, different deployment).
