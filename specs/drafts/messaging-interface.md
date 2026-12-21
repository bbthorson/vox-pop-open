---
status: draft
last_validated: 2026-12-20
---

# Spec: Messaging Interface, Admin Triage & Kinship Opt-In Boundary

**Status:** Draft design spec — Phase 1 decisions locked (2026-12-20), ready for implementation.

---

## 1. Goal, Scope & Non-Goals

Extend Vox Pop with three cohesive capabilities without bloating the core product or touching Tier 1 (`api.antiphony.dev`):

1. **Messaging-First Producer Interface (SMS today, RCS-ready — Phase 1 / Phase 3):** Let paid (`creator_pro`) creators triage and query their Vox Pop inbox by texting a phone number (e.g., *"summarize new voicemails"*, *"star the Philly call"*, *"mark #3 for Friday's episode"*, *"close last week's prompt"*) instead of opening the web dashboard.
2. **Lightweight Admin Triage via Messaging (Phase 2):** Keep the web operator console (`admin.voxpop.audio`, see [`specs/admin-dashboard.md`](../admin-dashboard.md)) as the source of truth for configuration, logs, billing, and debugging. Reuse the same messaging adapter for push alerts and compact, audited triage actions (e.g., `HIDE R42`, `DISMISS R42`, `ops: status`, `ops: sweep`, `ops: mute 4h`).
3. **Opt-In Boundary with Kinship (Phase 4):** Provide an explicit, opt-in sync boundary where hosts promote repeat/VIP callers, guests, or collaborators into Kinship's Layer 4 E2EE Private Vault as Shadow Contacts and emit lightweight, content-free Dunbar Vitality interaction events.

### Placement: In-place (no new `apps/` directory)

Following [`specs/data-separation.md`](../data-separation.md) § 2 (*"Don't reify every door into its own deployable; only when channel infrastructure demands it"*), [`specs/drafts/mcp-server.md`](mcp-server.md) § 2, and [`specs/plan-d-repo-split.md`](../plan-d-repo-split.md):

- **Phase 1 stays inside `apps/telephony` (transport door) and `apps/vox-pop-api` (BFF routing, auth, confirmation, and tool execution).**
- Twilio enforces one SMS webhook per phone number, and [`apps/telephony`](../../apps/telephony/src/app.ts) already owns the shared number, dedicated number provisioning, Twilio signature verification, and `POST /webhooks/sms` (TCPA `STOP`/`START` + caller-ID `YES`).
- Running the orchestration inside `apps/vox-pop-api` gives direct in-process access to the existing MCP tool handlers, `replyAppEnrichmentService`, `beginAdminAudit`, and Postgres stores without introducing a new Worker, CI job, DNS origin, or cross-Worker impersonation surface.

### Graduation triggers for a standalone `apps/messaging` Worker

Revisit extracting `apps/vox-pop-api/src/lib/messaging/` into its own `apps/messaging` Worker only when one of these triggers fires:

1. **LLM / PII credential isolation:** Strict security requirement that the LLM tool-calling loop never shares a Worker isolate or secret set (`DATABASE_URL`, `PII_ENCRYPTION_KEYS`, `PII_BLIND_INDEX_KEY`, `SESSION_JWT_PRIVATE_KEY`, `APP_DID_SIGNING_KEY`, `ADMIN_DIDS`) with the BFF.
2. **Stateful agent runtime:** Need for Cloudflare Durable Objects / Agents SDK (`AIChatAgent`, DO Alarms) to support per-producer scheduled digests, timed reminders, or live WebSocket chat streaming in `apps/web`.
3. **Omni-channel expansion beyond Twilio:** Adding Slack, Discord, WhatsApp, or direct Google RBM alongside SMS so the surface stops being "telephony's SMS webhook."

### Non-Goals

- No Tier 1 (`api.antiphony.dev`) changes.
- No auto-syncing of Vox Pop callers into Kinship.
- No `delete` or `publish` actions via SMS in Phase 1.
- No `apps/web` Settings UI in Phase 1 (API-first via `GET/PATCH /api/v1/users/me/messaging`; UI follows once backend SMS is proven).
- No Cloudflare Durable Objects (`agents` / `@cloudflare/ai-chat`) or `AI_SEARCH` bindings in Phase 1.
- No web-admin replacement: `erase`, `reveal`, and tier/billing grants remain strictly web-only.

---

## 2. Architecture, Package/Adapter Boundaries & Data Flow

### Module Map

```text
packages/shared/
  types/
    messaging.ts                 # Channel-agnostic InboundMessage, OutboundMessage,
                                 # RichCard / QuickReplyChip (RCS-ready), ConfirmationAction
    kinship.ts                   # Phase 4: KinshipShadowContactPayload, DunbarVitalityEvent
    features.ts                  # Add 'messaging.producer-sms' (creator_pro) to FeatureIdSchema

apps/telephony/                  # Tier 2 Door (Twilio transport ONLY — zero DB, zero LLM)
  src/
    adapters/inbound/rest/
      webhooks-sip.ts            # Extend POST /webhooks/sms -> normalize InboundMessage ->
                                 # immediate 200 <Response/> + deferFor(c) handoff to BFF
    lib/messaging/
      channel-adapter.ts         # MessagingChannelAdapter interface (parseWebhook, sendOutbound)
      twilio-sms-adapter.ts      # Phase 1: SMS/MMS via Twilio Messages API (explicit `From` line)
      twilio-rcs-adapter.ts      # Phase 3: RCS Business Messaging (cards, chips) + SMS fallback
    lib/twilio-numbers.ts        # Phase 3: smsEnabled: true + smsUrl + A2P Sender Pool

apps/vox-pop-api/                # Tier 2 BFF (Auth, routing, tool execution, state, Kinship port)
  src/
    lib/
      ports/
        messaging-outbound.ts    # OutboundMessagePort (Phase 2 proactive push via telephony)
        kinship-sync.ts          # Phase 4: KinshipSyncPort (opt-in Shadow Contact + Dunbar events)
      messaging/
        router.ts                # Deterministic precedence router
        auth-resolver.ts         # blindIndex(from) -> users(phone_verified=true) + line mode
        confirmation.ts          # Short-lived 2-step CONFIRM <4-digit> staging
        producer-agent.ts        # Stateless Vercel AI SDK generateText() loop on env.AI
        producer-tools.ts        # In-process MCP read tools + guarded triage / close_prompt tools
        admin-triage.ts          # Phase 2: deterministic ADMIN_DIDS command parser + admin_audit
        renderer.ts              # OutboundMessage -> concise SMS text (Phase 3: RCS cards/chips)
      report-alerts.ts           # Phase 2: fan-out operator alerts to OutboundMessagePort
      kinship/
        promotion.ts             # Phase 4: explicit host opt-in toggle on person_enrichments
        vitality-emitter.ts      # Phase 4: content-free Dunbar event emitter (opted-in only)
    adapters/
      inbound/rest/
        system-messaging.ts      # POST /api/v1/system/messaging/inbound (plain Hono, excluded
                                 # from /openapi.json; system-auth: callers ['telephony'])
        users-messaging.ts       # GET/PATCH /api/v1/users/me/messaging (creator_pro opt-in)
        people.ts                # Phase 4: POST /api/v1/people/:personUid/kinship
      outbound/postgres/
        messaging-store.ts       # user_messaging_settings, messaging_threads,
                                 # messaging_pending_actions
        kinship-outbox-store.ts  # Phase 4: kinship_outbox pull feed
```

### Channel-Agnostic Adapter Contract (`packages/shared/types/messaging.ts`)

Business logic only ever speaks `InboundMessage` and `OutboundMessage`. Every `OutboundMessage` **requires** `fallbackText` so SMS works from day one and RCS can gracefully fall back without altering upstream tool or router logic:

```ts
export type MessagingChannel = 'sms' | 'rcs';

export interface InboundMessage {
    provider: 'twilio';
    channel: MessagingChannel;
    providerMessageId: string; // Twilio MessageSid — idempotency key
    from: string;              // E.164 sender phone
    to: string;                // E.164 recipient (shared brand # or dedicated show #)
    text: string;
    chipPayload?: string;      // RCS suggested-reply postback (undefined for SMS)
    receivedAt: string;
}

export interface OutboundMessage {
    to: string;
    from: string;              // Preserve exact line (shared vs dedicated show #)
    preferredChannel: MessagingChannel;
    fallbackText: string;      // Mandatory: used for SMS and RCS fallback
    cards?: Array<{            // Rendered only by RCS adapter; ignored by SMS adapter
        title: string;
        subtitle?: string;
        mediaUrl?: string;     // Short-lived signed audio/waveform preview when supported
        dashboardUrl?: string;
    }>;
    quickReplies?: Array<{     // RCS suggested-reply chips (e.g. "Star #1", "Archive #1")
        label: string;
        payload: string;
    }>;
}
```

### Feature Gate Entry

Add `'messaging.producer-sms'` (`creator_pro`) to `FeatureIdSchema` in [`packages/shared/types/features.ts`](../../packages/shared/types/features.ts) and add its matching entry to `docs/features.yaml` (enforced by `packages/shared/types/features.test.ts`).

### End-to-End Request & Data Flow

```mermaid
flowchart TD
  A["Twilio SMS/RCS Webhook<br/>POST /webhooks/sms (apps/telephony)"] --> B["requireTwilioSignature() +<br/>Normalize to InboundMessage"]
  B --> C["Immediate 200 &lt;Response/&gt;<br/>+ deferFor(c) async handoff"]
  C --> D["POST /api/v1/system/messaging/inbound<br/>(apps/vox-pop-api, SYSTEM_AUTH_TOKEN_TELEPHONY)"]
  D --> E["MessageSid idempotency check<br/>(postgresIdempotencyStore)"]
  E --> F{"Precedence Router<br/>(lib/messaging/router.ts)"}

  F -->|"1. STOP / START"| G["setSmsOptOut() -> TCPA reply"]
  F -->|"2. Pending caller-ID YES"| H["confirmLatestCallerVerificationByPhone()"]
  F -->|"3. Auth + Line Resolution"| I["blindIndex(from) -> users(phone_verified=true)<br/>+ dedicated line check (connector_configs)"]

  I -->|"Dedicated line &amp; sender != owner"| J["Listener mode (auto-reply / capture link;<br/>NEVER exposes owner tools)"]
  I -->|"Unverified / free tier / disabled"| K["Polite refusal / settings link<br/>(rate-limited, zero LLM calls)"]
  I -->|"Verified owner"| L{"Pending Confirmation?"}

  L -->|"CONFIRM &lt;4-digit&gt; / CANCEL"| M["Execute or cancel staged action"]
  L -->|"Phase 2: ops: / alert code<br/>&amp; DID in ADMIN_DIDS"| N["Admin Triage Engine<br/>(beginAdminAudit -> BFF domain helpers)"]
  L -->|"Producer message"| O["Producer LLM Tool Loop<br/>(Workers AI + ai SDK generateText)"]

  O --> P["In-process MCP read tools<br/>(toMcpAuthor strips phone/email)"]
  P --> Q{"Public-impact / Destructive?"}
  Q -->|"Yes (e.g. close_prompt)"| R["Stage in messaging_pending_actions<br/>Reply with CONFIRM &lt;4-digit&gt;"]
  Q -->|"No (read / reversible triage)"| S["Execute &amp; update #1..#5 ref_map"]

  G & H & J & K & M & N & R & S --> T["Return OutboundMessage[] -> apps/telephony<br/>-> Twilio SMS (or RCS) reply"]
```

**Why async `<Response/>` + outbound API reply is load-bearing:** Twilio enforces a 15-second webhook timeout, and an LLM loop making 2–3 Antiphony/Postgres calls can exceed it or trigger retries. Returning `200 OK` with empty TwiML immediately and running inside `deferFor(c)` (`ctx.waitUntil`) — paired with `MessageSid` idempotency — prevents duplicate execution and keeps SMS and RCS on one outbound path.

**Phase 1 outbound shortcut:** In Phase 1, `POST /api/v1/system/messaging/inbound` returns `{ replies: OutboundMessage[] }` synchronously to `apps/telephony`'s background task, which sends them via `twilio-sms-adapter.ts` using `From = inbound.to`. No new inbound HTTP route is needed on `apps/telephony` until Phase 2 proactive admin push alerts introduce `POST /system/messaging/send`.

**Plain Hono exclusion from OpenAPI:** `apps/vox-pop-api/src/adapters/inbound/rest/system-messaging.ts` is a plain `Hono` router (mirroring [`systemCallerVerificationRoute`](../../apps/vox-pop-api/src/adapters/inbound/rest/caller-verification.ts) and [`adminRouter`](../../apps/vox-pop-api/src/adapters/inbound/rest/admin.ts)), so it contributes nothing to `/openapi.json` or `openapi.public.json` by construction.

### LLM Runtime & Why Not Cloudflare Agents SDK / AI Search in Phase 1

- **Locked Decision 1:** Use **Workers AI via the existing `env.AI` binding** ([`apps/vox-pop-api/src/lib/workers-ai.ts`](../../apps/vox-pop-api/src/lib/workers-ai.ts)) behind a stateless **Vercel AI SDK (`ai`)** `generateText()` + `tool()` + `stepCountIs()` loop.
- **Why `ai` instead of Cloudflare Agents SDK (`agents` / `AIChatAgent`):**
  - They sit at different layers: `ai` is the stateless LLM + tool-calling library (Cloudflare's own Agents docs import `ai`'s `streamText`/`tool`/`stepCountIs` and expose Workers AI through `ai`). `agents` adds a Durable Object runtime with per-instance SQLite storage, WebSockets, and alarms.
  - Keeping `apps/vox-pop-api` stateless preserves plain-Node local dev (`npm run dev:stack` via [`apps/vox-pop-api/src/index.ts`](../../apps/vox-pop-api/src/index.ts)) and Vitest + PGlite testing without adding Durable Object SQLite migrations beside Neon Postgres.
  - Each SMS turn is a discrete 2–5s `generateText()` call with ~6 rolling turns in Postgres (`messaging_threads`). If scheduled digests or WebSocket chat arrive later, the exact `ai` `tool()` definitions move cleanly into a Cloudflare `Agent` DO (likely inside a graduated `apps/messaging` Worker).
- **Why skip Cloudflare AI Search (`AI_SEARCH`) in Phase 1:**
  - AI Search introduces a third copy of reply transcripts (requiring deletion/erasure sync with [`reply-deletion.ts`](../../apps/vox-pop-api/src/lib/reply-deletion.ts) and [`account-erasure.ts`](../../apps/vox-pop-api/src/lib/account-erasure.ts), strict PII filtering before upload, and `remote: true` dev coupling).
  - Consistent with the bounded-scan note in [`replies.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/replies.ts), defer semantic search until real accounts exceed `SEARCH_SCAN_LIMIT = 100` — at which point AI Search plugs cleanly behind `search_replies` for both `/mcp` and SMS.
- **Swap seam:** Keep the model invocation behind a narrow `LlmToolRunner` wrapper inside `producer-agent.ts` so swapping to an external tool-calling model (e.g., Claude Haiku, Gemini Flash, GPT-4o-mini) is a one-line change if Workers AI tool-calling quality lags.

### In-Process MCP Tool Reuse & PII Boundary

`producer-tools.ts` invokes the existing MCP handlers directly from [`apps/vox-pop-api/src/adapters/inbound/mcp/tools.ts`](../../apps/vox-pop-api/src/adapters/inbound/mcp/tools.ts) with a resolved `McpToolContext` (`viewerUid`, `did`):

- `handleListPrompts`
- `handleSearchReplies`
- `handleGetReply`
- `handleGetPersonHistory`

All replier identities pass through `toMcpAuthor` ([`apps/vox-pop-api/src/adapters/inbound/mcp/pii.ts`](../../apps/vox-pop-api/src/adapters/inbound/mcp/pii.ts)) so listener `phoneNumber` and `email` **never** enter LLM context or outbound SMS/RCS payloads — even for phone-only callers. Inside `lib/messaging/`, the agent loop must never import `pii-crypto.ts` or issue raw SQL queries against `users`.

### Existing Inbound SMS Compatibility

[`webhooksSmsRoute`](../../apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts) already handles TCPA opt-out (`STOP`/`START`) and post-call caller-ID confirmation (`YES`) via [`systemCallerVerificationRoute`](../../apps/vox-pop-api/src/adapters/inbound/rest/caller-verification.ts). The BFF precedence router preserves both verbatim as steps 1 and 2 before producer or admin routing runs.

---

## 3. Number Topology, Pricing & Abuse Safeguards

| Topology | Monthly / Setup Cost (US) | A2P 10DLC & Throughput | Routing & Mode Handling |
| :--- | :--- | :--- | :--- |
| **Shared Brand Number (Base `creator_pro` — Phase 1)** | ~$1.15/mo for 1 local number + 1 A2P Brand ($4–$46 one-time) + 1 Standard/Mixed Campaign ($10/mo) + ~$0.0079/segment | Single A2P 10DLC (and later RCS RBM) registration covers the entire platform; Standard brand starts ~4.5–75 MPS depending on trust score | Route inbound `From` via `blindIndex('users.phone', from)` → verified `users` row (`phone_verified = true`, active, `creator_pro`, `producer_sms_enabled = true`) |
| **Dedicated Per-Show Number (Premium Add-On — Phase 3)** | ~$1.15/mo per show number + ~$0.0079/SMS segment + voice minutes | Attach all dedicated numbers to the **same** Twilio Messaging Service / A2P Campaign Sender Pool (up to 400 numbers per Standard Campaign before number-pooling approval) | Look up `To` via `findUidByDedicatedNumber(to)` ([`call-forwarding-lookup.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/call-forwarding-lookup.ts)). Update `provisionDedicatedNumber` ([`twilio-numbers.ts`](../../apps/telephony/src/lib/twilio-numbers.ts)) to set `smsEnabled: true`, `smsUrl`, and Sender Pool membership. Flip into **Owner/Command mode** only when `verifiedSenderUid === showOwnerUid`; otherwise stay in **Listener mode** (capture link / caller-ID confirm, zero owner tools) |

### Abuse & Cost Safeguards

1. **Geo-gating:** Reuse `isAllowedDestination` ([`apps/telephony/src/lib/geo-permissions.ts`](../../apps/telephony/src/lib/geo-permissions.ts), US/CA `+1` initially) on every outbound SMS/RCS send to block IRSF / international SMS pumping.
2. **Per-sender & per-tenant rate limits:** Dedicated buckets in `rateLimitStore` — e.g., 20 inbound producer commands/hour and 100/day per `uid`. Unknown, unverified, or free-tier senders trigger **zero** LLM calls and at most one rate-limited help reply per 24h (silent `<Response/>` thereafter).
3. **LLM step & SMS segment budgets:** Cap tool loop at 3–4 rounds (`stepCountIs(4)`) and cap outbound SMS at 320–480 characters (2–3 GSM-7 segments max), always attaching a `dashboardUrl` deep-link for full transcripts and audio playback.
4. **Dedicated-line spoofing mitigation:** Carrier-asserted SMS `From` is not cryptographic. Pairing `To === dedicatedNumber` + `From === verifiedOwnerPhone` + mandatory 2-step confirmation for public-impact actions + excluding destructive/billing/PII-reveal operations bounds blast radius.

---

## 4. Security, Tenant Isolation & Confirmation UX

### Sender Authentication & Tenant Scoping

- Look up inbound sender strictly via `blindIndex('users.phone', from)` against `users` where `phone_verified = true` (reusing the Twilio Verify OTP binding in [`user-auth.ts`](../../apps/vox-pop-api/src/adapters/outbound/postgres/user-auth.ts) and [`pii-crypto.ts`](../../apps/vox-pop-api/src/lib/pii-crypto.ts)).
- Reject disabled/deactivated accounts (`status !== 'active'`), unverified caller rows (`phone_verified = false`), free-tier accounts (`!hasPlan(tier, 'creator_pro')`), and accounts with `producer_sms_enabled = false`.
- Every tool runs strictly scoped to the resolved `viewerUid`. Write tools verify thread-root ownership through `assertViewerOwnsThreadRoot` ([`apps/vox-pop-api/src/lib/reply-ownership.ts`](../../apps/vox-pop-api/src/lib/reply-ownership.ts)) — a creator cannot triage another creator's reply even if guessing a `replyId`.

### Three-Tier Action Classification (Locked Decision 5)

| Tier | Confirmation | Phase 1 Tools | Later Phases |
| :--- | :--- | :--- | :--- |
| **1. Read-only** | None | `list_prompts`, `search_replies`, `get_reply`, `get_person_history` | Admin `ops: status` |
| **2. Reversible triage** | None — reply states change + undo hint | `triage_reply` (`status`, `isRead`, `starred`), `tag_reply` (`producer_tags`), `update_reply_notes` | — |
| **3. Public-impact / destructive** | Mandatory 2-step `CONFIRM <4-digit>` staged in `messaging_pending_actions` (5–10m TTL) | `close_prompt` (`setPromptStatus('archived')`) | Admin `HIDE`, `ops: sweep`, Kinship promotion |

**Why a 4-digit code instead of bare `YES`:** [`caller-verification.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/caller-verification.ts) already treats `YES` / `Y` / `CONFIRM` as post-call caller-ID confirmation. Requiring `CONFIRM <code>` (e.g., `CONFIRM 4821`, or `CANCEL`) prevents any collision and prevents accidental confirmation of a stale prompt.

**Excluded from SMS in Phase 1:** `delete` (reply or prompt) and `publish` (ATProto / public posting).

### Lightweight Admin Triage Boundary (Phase 2)

An inbound message enters `admin-triage.ts` **only** when all four gates hold:

1. Sender resolves to a verified, active `users` row (`phone_verified = true`).
2. That user's verified `bluesky_did` is in `ADMIN_DIDS` ([`admin-auth.ts`](../../apps/vox-pop-api/src/middleware/admin-auth.ts)).
3. `user_messaging_settings.admin_triage_enabled = true` (explicit opt-in, default `false`).
4. Message carries an explicit `ops:` prefix (`ops: status`, `ops: sweep`, `ops: mute 4h`) or references an active short-lived alert code (`HIDE R42`, `DISMISS R42`).

- **Alert fan-out:** Extend [`apps/vox-pop-api/src/lib/report-alerts.ts`](../../apps/vox-pop-api/src/lib/report-alerts.ts) to optionally dispatch alerts via `OutboundMessagePort` (calling a new `POST /system/messaging/send` route on `apps/telephony`). Preserve the existing lock-screen privacy rule: send only the report reason and opaque alert code (`R42`), **never** the reported prompt's text.
- **Audit trail:** Every admin triage mutation calls `beginAdminAudit` / `completeAdminAudit` ([`admin.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/admin.ts), table in [`0009_admin_audit.sql`](../../apps/vox-pop-api/migrations/0009_admin_audit.sql)) with `via=sms` metadata and respects `RATE_LIMITS.sensitive` / `hourly`.
- **Hard web-only exclusions:** `POST /admin/users/:uid/erase`, `POST /admin/users/:uid/reveal`, and tier/billing grants are **never** exposed over messaging due to SMS SIM-swap risk relative to ATProto OAuth + Cloudflare Access on `admin.voxpop.audio`.

---

## 5. Opt-In Boundary with Kinship (Phase 4)

Kinship uses a 4-layer ATProto Spaces topology (public card, outbound Channel Spaces, Context Spaces, and an E2EE Private Vault with a local `op-sqlite` Dunbar Vitality ledger) built for bilateral human relationships. Vox Pop callers are mostly asymmetric, high-volume, non-ATProto listeners whose contact info lives in Vox Pop's encrypted PII store.

### Design Constraints

- **Zero auto-sync:** Callers stay exclusively inside Vox Pop (`users`, `people`, `person_enrichments`). Raw voicemail audio, transcripts, and caller phone numbers never auto-flow into Kinship.
- **Explicit host promotion:** A host promotes a specific `(viewer_uid, target_uid)` pair via `POST /api/v1/people/:personUid/kinship` (or confirmed producer SMS in a later iteration).
- **Layer 4 only:** Sync targets **only** Kinship Layer 4 (E2EE Private Vault / local `op-sqlite` Dunbar ledger) — never Kinship Layer 1 (public card) or Layer 2 (outbound Channel Spaces).

### Shadow Contact Payload (PII-minimal by default)

```json
{
  "shadowId": "ksh_...",
  "source": "vox-pop",
  "externalRef": "voxpop:uid:<targetUid>",
  "displayName": "<viewerDisplayName>",
  "tags": ["vip", "guest"],
  "linkedDid": "did:plc:... (only when present)"
}
```

- Phone numbers are **omitted by default** and never stored plaintext in `kinship_outbox` or logs.
- Only when the host explicitly sets `kinship_include_phone = true` is the phone number decrypted on-demand at the authenticated client's vault-ingest boundary.

### Dunbar Vitality Events & Transport

When `person_enrichments.kinship_sync_enabled = true`, hooks in [`reply-creation.ts`](../../apps/vox-pop-api/src/lib/reply-creation.ts) and [`replies-mutations.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/replies-mutations.ts) append lightweight, content-free events to `kinship_outbox`:

- `voxpop.voicemail.received` — inbound interaction (`replyId`, `durationSec`, `occurredAt`, weight `medium`; no transcript/audio/phone).
- `voxpop.reply.starred` / `voxpop.reply.featured` — host curation signal (weight `high`).
- `voxpop.did.linked` — emitted when a promoted caller later links an ATProto DID so Kinship can offer a one-tap **Shadow Contact → bilateral Context Space** upgrade.

- **Transport (pull feed):** Expose `GET /api/v1/kinship/events?cursor=` and `POST /api/v1/kinship/events/ack` authenticated by the host's existing BFF session JWT or personal API key. Because Kinship's vault and Dunbar ledger are local-first (`op-sqlite`), pull requires zero new Kinship server infrastructure.
- **Reversible:** Demoting sets `kinship_sync_enabled = false`, immediately halting future event emission without mutating Vox Pop history.

---

## 6. Database & Migration Plan

### Existing Schema Reused As-Is

- `users.phone_hash`, `users.phone_ciphertext`, `users.phone_verified`, and `users_phone_hash_verified_key` ([`0031_caller_id_verification.sql`](../../apps/vox-pop-api/migrations/0031_caller_id_verification.sql)).
- `sms_opt_outs(phone_hash)` ([`0031_caller_id_verification.sql`](../../apps/vox-pop-api/migrations/0031_caller_id_verification.sql)).
- `connector_configs_telephony_voxpop_idx` ([`0002_wave2_enrichment_crm.sql`](../../apps/vox-pop-api/migrations/0002_wave2_enrichment_crm.sql)).
- `idempotency_keys` via [`postgresIdempotencyStore`](../../apps/vox-pop-api/src/adapters/outbound/postgres/idempotency-store.ts), keyed by `{ uid: 'messaging:' + senderPhoneHash, keyHash: sha256(providerMessageId) }`.
- `admin_audit` ([`0009_admin_audit.sql`](../../apps/vox-pop-api/migrations/0009_admin_audit.sql)).

### New Migrations (Next Number Is `0035`)

All `expires_at` columns register with the existing hourly cron in [`apps/vox-pop-api/src/lib/ttl-sweep.ts`](../../apps/vox-pop-api/src/lib/ttl-sweep.ts).

#### `0035_messaging_producer.sql` (Phase 1)

```sql
-- Producer triage fields on reply_enrichments (Decision 2).
ALTER TABLE reply_enrichments
    ADD COLUMN IF NOT EXISTS starred       boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS producer_tags text[];

-- Per-user messaging opt-in and channel preferences.
CREATE TABLE IF NOT EXISTS user_messaging_settings (
    uid                  text PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
    producer_sms_enabled boolean     NOT NULL DEFAULT false,
    admin_triage_enabled boolean     NOT NULL DEFAULT false,
    preferred_channel    text        NOT NULL DEFAULT 'sms', -- 'sms' | 'rcs'
    muted_until          timestamptz,
    updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Short-lived conversation context + numbered #1..#5 ref map (24h TTL).
CREATE TABLE IF NOT EXISTS messaging_threads (
    uid          text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    line_e164    text        NOT NULL, -- shared brand # or dedicated show #
    channel      text        NOT NULL DEFAULT 'sms',
    recent_turns jsonb       NOT NULL DEFAULT '[]'::jsonb,
    ref_map      jsonb       NOT NULL DEFAULT '{}'::jsonb, -- {"1": "replyPostId", ...}
    updated_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    PRIMARY KEY (uid, line_e164)
);

CREATE INDEX IF NOT EXISTS messaging_threads_expires_idx
    ON messaging_threads (expires_at);

-- Two-step confirmation staging for public-impact / destructive actions (5–10m TTL).
CREATE TABLE IF NOT EXISTS messaging_pending_actions (
    id           text        PRIMARY KEY,
    uid          text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    line_e164    text        NOT NULL,
    scope        text        NOT NULL, -- 'producer' | 'admin'
    confirm_code text        NOT NULL, -- 4-digit numeric code (never bare 'YES')
    action_type  text        NOT NULL, -- e.g. 'prompt.close', 'admin.report.hide'
    payload      jsonb       NOT NULL,
    summary_text text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    consumed_at  timestamptz
);

CREATE INDEX IF NOT EXISTS messaging_pending_uid_active_idx
    ON messaging_pending_actions (uid, line_e164, created_at DESC)
    WHERE consumed_at IS NULL;
```

#### `0036_admin_alert_codes.sql` (Phase 2)

```sql
-- Maps short human-typable codes (R1, R2, ...) to report subjects with TTL.
CREATE TABLE IF NOT EXISTS admin_alert_codes (
    code         text        PRIMARY KEY, -- e.g. 'R42'
    subject_type text        NOT NULL,    -- e.g. 'prompt'
    subject_id   text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_alert_codes_expires_idx
    ON admin_alert_codes (expires_at);
```

#### `0037_kinship_opt_in.sql` (Phase 4)

```sql
-- Opt-in Shadow Contact promotion flags per (host, listener).
ALTER TABLE person_enrichments
    ADD COLUMN IF NOT EXISTS kinship_sync_enabled  boolean     NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS kinship_shadow_id     text,
    ADD COLUMN IF NOT EXISTS kinship_include_phone boolean     NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS kinship_promoted_at   timestamptz;

-- Content-free Dunbar Vitality outbox (pull-consumed by host's local Kinship vault).
CREATE TABLE IF NOT EXISTS kinship_outbox (
    event_id          text        PRIMARY KEY,
    viewer_uid        text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    kinship_shadow_id text        NOT NULL,
    event_type        text        NOT NULL, -- 'voxpop.voicemail.received' | 'voxpop.reply.starred' | ...
    payload           jsonb       NOT NULL, -- never contains phone, transcript, or audio bytes
    created_at        timestamptz NOT NULL DEFAULT now(),
    acked_at          timestamptz,
    expires_at        timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS kinship_outbox_viewer_unacked_idx
    ON kinship_outbox (viewer_uid, created_at ASC)
    WHERE acked_at IS NULL;
```

---

## 7. Settled Phase 1 Decisions & Phased Roadmap

### Locked Decisions (2026-12-20)

| # | Decision | Choice |
| :--- | :--- | :--- |
| Placement | New `apps/` directory? | **In-place** inside `apps/telephony` + `apps/vox-pop-api` (graduate on trigger). |
| 1 | LLM runtime | **Workers AI (`env.AI`) + stateless Vercel AI SDK (`ai`) `generateText()` loop** — no Durable Objects / `AI_SEARCH` in Phase 1. |
| 2 | Reply triage write surface | **Full reversible triage + add `starred` & `producer_tags`** to `reply_enrichments` (`ComposedReplyView`, REST mutations, and SMS tools). |
| 3 | Admin triage timing | **Defer to Phase 2** (`ops:` commands, `0036_admin_alert_codes.sql`, `report-alerts.ts` SMS fan-out). |
| 4 | Opt-in & Settings surface | **BFF API only (`GET/PATCH /api/v1/users/me/messaging`)** in Phase 1; revisit `apps/web` Settings UI after backend SMS works. |
| 5 | Confirmation-gated actions | **Include `close_prompt` behind 2-step `CONFIRM <4-digit>`** in Phase 1; reversible reply triage single-turn with undo hint; exclude `delete` and `publish`. |

### Phase 1 Deliverables (MVP)

1. **Shared contracts (`packages/shared`):** `packages/shared/types/messaging.ts` + `'messaging.producer-sms'` in [`features.ts`](../../packages/shared/types/features.ts) and `docs/features.yaml`.
2. **Migration & stores (`apps/vox-pop-api`):** `migrations/0035_messaging_producer.sql`, `src/adapters/outbound/postgres/messaging-store.ts`, TTL cleanup in [`ttl-sweep.ts`](../../apps/vox-pop-api/src/lib/ttl-sweep.ts), plus `starred` / `producerTags` exposed on `ComposedReplyView` and [`replies-mutations.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/replies-mutations.ts).
3. **BFF messaging engine (`apps/vox-pop-api`):** `src/lib/messaging/{router,auth-resolver,confirmation,producer-agent,producer-tools,renderer}.ts`, `src/adapters/inbound/rest/system-messaging.ts` (plain Hono, `requireSystemAuth({ callers: ['telephony'] })`), and `src/adapters/inbound/rest/users-messaging.ts` (`GET/PATCH /api/v1/users/me/messaging`).
4. **Phase 1 tool set (8 tools):**
   - Existing MCP read tools reused in-process: `list_prompts`, `search_replies`, `get_reply`, `get_person_history`.
   - New reversible triage tools: `triage_reply` (`status`, `isRead`, `starred`), `tag_reply` (add/remove `producer_tags`), `update_reply_notes`.
   - Confirmation-gated tool: `close_prompt` (`setPromptStatus('archived')` via `CONFIRM <4-digit>`).
5. **Telephony door (`apps/telephony`):** `src/lib/messaging/{channel-adapter,twilio-sms-adapter}.ts` and updated [`webhooksSmsRoute`](../../apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts) returning immediate `200 <Response/>` + `deferFor(c)` handoff and outbound delivery using `From = inbound.to`.

### Phase 1 Verification Matrix

- **Vitest + PGlite tests:**
  - Precedence: `STOP`/`START` and pending caller-ID `YES` remain unchanged.
  - Authz & isolation: unknown, unverified, free-tier, disabled, and opted-out senders trigger zero LLM calls and zero mutations; creator A cannot triage or close creator B's reply/prompt.
  - Idempotency: replaying the same Twilio `MessageSid` performs zero duplicate mutations and sends zero duplicate SMS.
  - PII redaction contract: serialized LLM prompt and tool outputs never contain any listener `phoneNumber` or `email`.
  - Numbered reference resolution: *"summarize new voicemails"* populates `ref_map` → *"star #2 and tag friday-ep"* mutates the exact reply.
  - Confirmation lifecycle: `close_prompt` stages a `CONFIRM <4-digit>` row, rejects bare `YES` and wrong/expired codes, cancels on `CANCEL`, and executes once on exact match.
  - OpenAPI isolation: `openapi-contract.test.ts` continues to pass with zero `/system/messaging` routes emitted.
- **Live E2E smoke test:** Run `npm run dev:stack` with a tunnel pointing a test Twilio number's SMS webhook at `apps/telephony`'s `/webhooks/sms`, enable `producer_sms_enabled` on a verified `creator_pro` dev account via `PATCH /api/v1/users/me/messaging`, and test *"summarize new voicemails"* → *"star #1 for Friday's episode"* → *"close my oldest prompt"* → `CONFIRM <code>`.

### Phases 2–4 Milestones

- **Phase 2 — Admin Triage:** `0036_admin_alert_codes.sql`, `admin-triage.ts`, `POST /system/messaging/send` on `apps/telephony`, `OutboundMessagePort`, and SMS fan-out in [`report-alerts.ts`](../../apps/vox-pop-api/src/lib/report-alerts.ts).
- **Phase 3 — Dedicated-Number Owner Mode & RCS:** Extend [`provisionDedicatedNumber`](../../apps/telephony/src/lib/twilio-numbers.ts) (`smsEnabled: true`, `smsUrl`, A2P Sender Pool), `To`-based Owner vs Listener routing, and `twilio-rcs-adapter.ts` rendering `cards` and `quickReplies` with automatic SMS fallback. (Also evaluate `AI_SEARCH` if accounts exceed 100 replies.)
- **Phase 4 — Opt-In Kinship Boundary:** `0037_kinship_opt_in.sql`, `packages/shared/types/kinship.ts`, `POST /api/v1/people/:personUid/kinship`, `kinship_outbox` hooks on reply creation/starring/DID-linking, and pull-feed endpoints (`GET /api/v1/kinship/events`, `POST /api/v1/kinship/events/ack`).
