---
status: active
last_validated: 2026-12-18
---

# Dedicated phone hotline

A creator's own Twilio number that listeners dial directly — no forwarding, no
`ForwardedFrom` header. `findUserByDedicatedNumber(Called)` resolves the creator
straight from the number that was dialled.

**Catalog entry:** `telephony.dedicated-numbers` · **Creator Pro** · rationale: `recurring_cost`

## Where it's accessed

Same wizard as [call forwarding](telephony-call-forwarding.md) — the creator
picks "Dedicated Number" instead of the shared one, which sends
`numberKind: 'dedicated'` in the setup body (the kind of number — shared vs.
dedicated, `NumberKindSchema` in `packages/shared/types/records.ts` — not the
account plan). Served by
[`call-forwarding.ts`](../../apps/telephony/src/adapters/inbound/rest/call-forwarding.ts);
the switch constant lives in
[`packages/shared/types/channels.ts`](../../packages/shared/types/channels.ts).

## Two independent switches, and they are not the same thing

This is the distinction most worth getting right about this feature.

### 1. The tier gate — `requireCreatorPro()`

Same gate as call forwarding, same middleware
([`verified-user.ts`](../../apps/telephony/src/middleware/verified-user.ts)),
because it is the same route. Answers *"is this account allowed to spend?"*

### 2. The cost kill-switch — `DEDICATED_NUMBERS_ENABLED`

**Not a tier gate.** Answers *"is anyone allowed to spend right now?"* — and the
answer is currently no, for everyone, paid accounts included.

Every dedicated number is a real recurring Twilio purchase that must be released
by hand, and a mis-click buys one immediately. So provisioning is switched off
until the flow has been tested end-to-end.

**Two halves. Flip BOTH to re-enable:**

| Half | Where | What it does |
| --- | --- | --- |
| `DEDICATED_NUMBERS_ENABLED` | [`packages/shared/types/channels.ts`](../../packages/shared/types/channels.ts) | Greys the affordance out in the UI, and hides the failed-state "Upgrade" button — which would otherwise delete a working config before navigating |
| `TELEPHONY_DEDICATED_NUMBERS_ENABLED` | env var on the telephony Cloudflare Worker (`vox-pop-telephony`) | 503s a `numberKind: 'dedicated'` setup regardless of what the browser sends |

**The env var is the enforcing half.** The constant is client-side and advisory;
flipping only it would grey in a button that still 503s.

## Why it's paid

~$1.15/mo line rental per number, plus per-minute PSTN on every call and
per-lookup charges. Unlike the shared number, this cost is attributable to one
creator, which is the cleanest possible case for a paid tier.

## Ties into

[`telephony.call-forwarding`](telephony-call-forwarding.md) — same wizard, same
route, same gate, different number kind.

## Current state

Unreachable because the kill-switch is off: even a `creator_pro` account gets a
503. The tier side is not the obstacle. There is no billing, but an operator
grants `creator_pro` with `scripts/grant-tier.mjs`
([`../feature-gates.md`](../feature-gates.md) § How an account becomes
`creator_pro`). Re-enabling means testing number purchase and release end to
end, then flipping both halves of the kill-switch; the steps are in
[`../../specs/drafts/partner-readiness.md`](../../specs/drafts/partner-readiness.md) § 5.
