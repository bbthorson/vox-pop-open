---
status: design
last_validated: 2026-08-13
---

# Scheduled callbacks

The escape hatch from async voicemail: instead of trading messages, propose a
time, and Vox Pop bridges the call between both parties at that time.

**Catalog entry:** `mobile.scheduled-callbacks` · **Creator Pro (intended)** · rationale: `recurring_cost`

## Where it would live

[`apps/mobile/src/services/call-forwarding.ts`](../../apps/mobile/src/services/call-forwarding.ts).
Design in `specs/future/callback-scheduling.md` § 6.

## Why it would be paid

The most expensive single action in the product. Each callback is an A ↔ Vox Pop
↔ B bridge — **up to three Twilio legs**, all billed per minute, all initiated by
one tap. A feature that can spend three call-minutes per invocation cannot sit on
the free tier.

## Where the gate goes

On the *propose/schedule* affordance, not on the bridge itself. Once a callback
is scheduled, both parties are expecting it; failing the bridge at connect time
because an entitlement lapsed in between would break the call for the *other*
person, who never agreed to anything and isn't the account holder.

This is the same principle that keeps `DELETE` open on
[call forwarding](telephony-call-forwarding.md): **gate the spend, not the
teardown or the third party.**

## Ties into

[`mobile.capture-all-calling`](mobile-capture-all-calling.md) — callbacks are the
escape hatch from the async flow capture-all creates.

## Current state

Design-only. Nothing built.
