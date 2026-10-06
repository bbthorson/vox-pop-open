---
status: design
last_validated: 2026-10-06
---

# Capture-all calling

Unconditional call forwarding on the consumer app: instead of only catching
missed calls, every inbound call routes through Vox Pop, gets screened against
the caller's standing, and either rings through or goes to voicemail.

**Catalog entry:** `mobile.capture-all-calling` · **Creator Pro (intended)** · rationale: `recurring_cost`

## Where it would live

[`apps/mobile/src/services/call-forwarding.ts`](../../apps/mobile/src/services/call-forwarding.ts).
Design in `specs/future/mobile-app.md` § 2, § 6.

## The free/paid line

- **Free:** missed-call rewrite only — Vox Pop catches what the user didn't
  answer.
- **Paid:** capture-all — give out a Vox Pop number, native screening, every call
  mediated.

## What already shipped, ungated

The screening **allowlist data model and CRUD** landed 2026-06-06 (BFF
`GET/POST/PATCH/DELETE /api/v1/users/me/screening`, catalog entry
`inbox.screening`). Storing and editing rules is free and stays free.

The gate is on the *behavioural* half — actually evaluating a rule to decide
ring-through vs. screen — which only exists once capture-all does. This split is
worth preserving: a user can build their rules on the free tier and have them
take effect when they upgrade, rather than facing an empty configuration screen
behind a paywall.

## Why it would be paid

Same cost vector as [call forwarding](telephony-call-forwarding.md): capture-all
means every call becomes a PSTN leg Vox Pop pays for, not just the missed ones.
Strictly more expensive than the missed-call path, per user, per call.

## Ties into

[`inbox.screening`](../features.yaml) (the rules it evaluates),
[`telephony.dedicated-numbers`](telephony-dedicated-numbers.md) (the number given
out).

## Current state

Not built. The groundwork it needs now exists in `apps/mobile` — sync flush/pull,
playback, the contact import and the screening allowlist UI
(`/settings/screening`) are all wired — but nothing forwards unconditionally or
acts on a rule at call time; telephony's evaluation of the allowlist is this
feature.

Ungated because there is nothing to gate, **not** because it is waiting for a
sweep: the consolidation pass ran on 2026-08-13 and closed. A tier check on a
code path that doesn't run is a comment that typechecks. When capture-all is
actually built, its gate lands in the same change, per the checklist in
[`docs/feature-gates.md`](../feature-gates.md).

The server-side pieces it will need already exist: `requireCreatorPro()` in both
the BFF and telephony, and the shared `TierRequiredError` shape that
`apps/mobile` can branch on to pick its upsell copy.
