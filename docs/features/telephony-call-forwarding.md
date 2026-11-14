---
status: active
last_validated: 2026-11-14
---

# Call forwarding

Route a creator's personal phone into their Vox Pop inbox. Calls they don't
answer forward to a Vox Pop number, the caller leaves a voicemail, and that
voicemail lands in the inbox as a reply hung off a prompt.

**Catalog entry:** `telephony.call-forwarding` · **Creator Pro** · rationale: `recurring_cost`

## Where it's accessed

- Creator sets it up in settings —
  [`CallForwardingSetup.tsx`](../../apps/web/src/components/features/user/CallForwardingSetup.tsx)
- Served by
  [`call-forwarding.ts`](../../apps/telephony/src/adapters/inbound/rest/call-forwarding.ts)
  on the telephony service, over
  [`forwarding.ts`](../../apps/telephony/src/lib/forwarding.ts)
- Config record persisted via
  [`packages/hosted/services/call-forwarding.ts`](../../packages/hosted/services/call-forwarding.ts)

## The gate

Enforced server-side in
[`verified-user.ts`](../../apps/telephony/src/middleware/verified-user.ts) by
`requireCreatorPro()`, which guards exactly the two routes that spend money:

| Route | Gated | Why |
| --- | --- | --- |
| `POST /users/me/call-forwarding` | ✅ | Buys or binds a number, opens a PSTN path |
| `POST /users/me/call-forwarding/verify` | ✅ | Places a billed outbound call |
| `GET /users/me/call-forwarding` | ❌ | Reads cost nothing |
| `GET /users/me/call-forwarding/instructions` | ❌ | Reads cost nothing |
| `DELETE /users/me/call-forwarding` | ❌ | **Teardown must stay open** |

`DELETE` staying open is deliberate and load-bearing: a creator whose plan lapses
has a live carrier redirect pointed at Vox Pop, and only Vox Pop can release it.
Locking them out of the delete path would strand a real phone line.

The tier comes from the BFF's `GET /users/me` on the caller's bearer
(`resolveViewer`), never from the request. Telephony doesn't verify session
tokens itself, so asking the BFF is the only trustworthy source. A
profile with no `tier` normalises to `free`, so it **fails closed** — an
unparseable or legacy user doc is refused rather than waved through.

Rejections return 403 with the shared `TierRequiredError` shape
([`packages/shared/types/features.ts`](../../packages/shared/types/features.ts)):
`{ code: 'TIER_REQUIRED', feature: 'telephony.call-forwarding', requiredTier: 'creator_pro' }`.

## Why it's paid

The only rationale in the catalog with a direct monthly invoice behind it. Every
PSTN leg bills per minute, every carrier lookup bills per call, and a dedicated
line rents at ~$1.15/mo. This applies to the **shared** number too, which is why
the free "forward my phone" path is gated rather than merely capped — the cost
does not disappear just because the number is shared.

That cost story is what makes this gate durable. Contrast
[`prompts.live-limit`](../features.yaml), which capped free accounts at one live
prompt: nothing about serving a second prompt costs anything, so that cap was a
willingness-to-pay lever and was dropped in favour of this one.

## ⚠️ Two different things are called "tier" here

- **Account tier** — `free` / `creator_pro` on `UserRecord`. The plan someone
  pays for. **This is what the gate checks.**
- **Record tier** — `tier: 'free' | 'paid'` on `CallForwardingConfig` and in the
  setup request body. Means **shared vs. dedicated number**. Says nothing about
  billing.

Sending `tier: 'paid'` in the body does not claim a plan and cannot get past the
gate; there's a regression test for exactly that. The collision is real and
confusing enough that it produced a bad PR in August 2026 — renaming the record
field to `numberKind: 'shared' | 'dedicated'` is the fix. Its old blocker, a
Firestore index change, is gone: the config is jsonb in Postgres now, so the
rename is one migration (see `docs/tech-debt.md`, § `CallForwardingConfig.tier`).

## Ties into

[`telephony.dedicated-numbers`](telephony-dedicated-numbers.md) (the other number
kind, separately kill-switched), `telephony.ivr-door` (what answers the call),
`capture.sms-verification` (confirming the creator owns the line).

## Current state

**The gate is live and an account can now pass it.** `setUserTier` writes
`UserRecord.tier`, reachable via
`PUT /api/v1/system/users/:uid/tier` and
[`scripts/grant-tier.mjs`](../../scripts/grant-tier.mjs). Until 2026-08-13
nothing wrote that field at all, so this feature was gated, shipped, and
unreachable by everyone. Grants are still an **operator action** — there is no
Stripe and no self-serve purchase — so in practice the gate opens one account at
a time, by hand. Dedicated-number provisioning remains separately switched off
(`TELEPHONY_DEDICATED_NUMBERS_ENABLED`), which is a cost guard, not this gate.

**The client upsell is in place.**
[`CallForwardingSetup.tsx`](../../apps/web/src/components/features/user/CallForwardingSetup.tsx)
reads the viewer's tier on mount via
[`useViewerTier`](../../apps/web/src/hooks/use-viewer-tier.ts) and renders
[`FeatureUpsell`](../../apps/web/src/components/features/billing/FeatureUpsell.tsx)
instead of the start button. A free user no longer enters a phone number, waits
on a Twilio line-type lookup, picks a tier, and *then* meets a 403.

It also still branches on the 403's `code` at submit and at verify, because the
client's read and the server's answer can legitimately disagree — a plan can
lapse mid-session, and `useViewerTier` fails to `free` on a read error where the
server would not. The client check is copy; the server check is the gate.

**The upsell is a banner, not a replacement.** An account that configured
forwarding while paid and then lapsed still sees its config and its Remove
button. Reads and `DELETE` are deliberately ungated — a locked delete would
strand a live carrier redirect only Vox Pop can release.
