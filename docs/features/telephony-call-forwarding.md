---
status: active
last_validated: 2026-08-13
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
(`resolveViewer`), never from the request. Telephony has no `firebase-admin` and
cannot verify a token itself, so asking the BFF is the only trustworthy source. A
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
field to `numberKind: 'shared' | 'dedicated'` is the fix, deferred because it
needs a dual-read window and a Firestore index change (see `docs/tech-debt.md`).

## Ties into

[`telephony.dedicated-numbers`](telephony-dedicated-numbers.md) (the other number
kind, separately kill-switched), `telephony.ivr-door` (what answers the call),
`capture.sms-verification` (confirming the creator owns the line).

## Current state

**The gate is live and nothing can pass it.** No code path writes
`UserRecord.tier = 'creator_pro'` — billing is schema-only and there is no admin
grant — so call forwarding is currently unreachable for every account. Accepted
knowingly: telephony is pre-launch and dedicated provisioning is separately
switched off. It unblocks when `billing.subscriptions` lands a tier write path.

**The client upsell is missing.** A free user still fills in the whole wizard and
only meets the 403 at submit;
[`CallForwardingSetup.tsx`](../../apps/web/src/components/features/user/CallForwardingSetup.tsx)
surfaces `err.message` but does not branch on `code`. Catching `TIER_REQUIRED`
early and showing the upsell instead of the form is the remaining work.
