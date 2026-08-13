---
status: active
last_validated: 2026-08-13
---

# Feature gates

**The registry moved.** What features exist, where they live, and which are paid
now lives in [`docs/features.yaml`](features.yaml), with a doc per gated feature
in [`docs/features/`](features/). This file keeps only the *policy* — what earns
a gate, and how one gets built.

Why it moved: this file used to hold the whole registry as a markdown table. In
August 2026 three branches independently rewrote that table, and one of them
marked telephony gating **In place** at a point when nothing in the tree read
`UserRecord.tier` at all. Nothing caught it, because a table cannot be checked
against the code it describes. The catalog can be, and is —
`packages/shared/types/features.test.ts` fails CI if a paid feature claims an
enforcement point that has no tier check in it.

## What earns a gate

**Direct recurring cost, not willingness to pay.** A gate with a bill behind it
survives a pricing rethink; a gate without one is a lever that gets moved and
eventually removed.

The catalog records this as `rationale` on every paid entry:

| `rationale` | Meaning | Example |
| :--- | :--- | :--- |
| `recurring_cost` | A real invoice arrives whether or not the feature is used | Phone lines: ~$1.15/mo per dedicated number, plus per-minute PSTN and per-call Lookup |
| `compute_cost` | Variable cost that scales with usage | Per-reply LLM inference, audio denoising |
| `willingness_to_pay` | No cost story — priced because it's valuable | Advanced analytics (the only one, and flagged as the weakest) |

The worked example of the third category being dropped is `prompts.live-limit`:
capping free accounts at one live prompt was proposed twice and built never,
because a second live prompt costs nothing to serve. It was superseded by phone
ingress, which has an actual bill.

**Free by policy, regardless of tier:** web recording, prompt creation, the embed
widget, speech-to-text transcription (it runs on Antiphony, not our compute), and
the public profile.

## Gate types

- **`tier`** — the viewer's `tier` from `ProfileViewSelfSchema`
  (`'free' | 'creator_pro'`). The default. Read from the BFF's `GET /users/me`,
  **never** from the request.
- **`org-tier`** — the organization's tier from `OrganizationRecordSchema`
  (`'free' | 'pro' | 'business' | 'enterprise'`). For features unlocked by the
  *org* paying rather than the individual.
- **`flag`** — a named boolean, not yet introduced. Reserved for gating that
  doesn't map to billing: alpha access, A/B rollouts, internal tools.

Prefer `tier`. Use `flag` only when the gate genuinely can't be derived from
billing state.

> ### ⚠️ Three unrelated things are called `tier`
>
> | Field | Values | Means |
> | :--- | :--- | :--- |
> | `UserRecord.tier` | `free \| creator_pro` | the plan someone pays for — **this is what gates check** |
> | `CallForwardingConfig.tier` | `free \| paid` | shared vs. dedicated **number**; says nothing about billing |
> | `OrganizationRecord.tier` | `free \| pro \| business \| enterprise` | the org's plan |
>
> A fourth list, `PlanId` in [`plans.ts`](../apps/public/src/content/plans.ts),
> matches none of them exactly. Conflating the first two is what produced the bad
> August 2026 PR. Renaming the call-forwarding field to
> `numberKind: 'shared' | 'dedicated'` is the fix — deferred, because it needs a
> dual-read window and a Firestore index change. See
> [`docs/tech-debt.md`](tech-debt.md).

## How a gate gets built

1. **Server-side first, on the route that spends.** A client-side check is copy,
   not a gate. Enforce where the money is committed.
2. **Read the tier from the server's view of the bearer.** Anything the caller
   sends is a claim, not a fact.
3. **Fail closed.** A missing or unparseable `tier` normalises to `free`.
4. **Gate the spend, not the teardown.** Reads and deletes stay open — someone
   whose plan lapsed must still be able to see and dismantle what they set up. A
   locked delete on call forwarding would strand a live carrier redirect only Vox
   Pop can release.
5. **Return `TierRequiredError`** (`shared/types/features`): `code`, the
   `feature` id, and `requiredTier`. The feature id is what lets a client show
   the right upsell instead of one generic message.
6. **Add the upsell before the wizard, not after it.** A gate whose refusal
   arrives at submit makes the user do the work twice.

`requireCreatorPro()` in
[`verified-user.ts`](../apps/telephony/src/middleware/verified-user.ts) is the
reference implementation. The BFF will need a twin of it; when that lands it must
emit the same shape from the same shared schema.

## Ship-ungated, with one exception

Features ship **ungated** during the build-up, and the gates land in one
consolidated pass before public beta — so gating code sits in a few known places
instead of scattering through feature commits.

The one exception is phone ingress, gated in code today, because it is the only
feature where shipping ungated spends money per user.

### Consolidation checklist

1. Walk [`docs/features.yaml`](features.yaml) for `paid: true` entries.
2. For each, add the gate at its `enforced_at` surface.
3. Add the upsell copy. Mirror the pricing page's visual register so every gate
   reads as one product surface.
4. Add an E2E pair per gate: free → upsell renders; `creator_pro` → feature renders.
5. Remove the entry from `UNGATED_PENDING_CONSOLIDATION` in
   `packages/shared/types/features.test.ts`. The enforcement assertion starts
   checking it, so this step fails loudly if step 2 didn't really happen.

## ⚠️ Nothing can pass any gate today

No code path writes `UserRecord.tier = 'creator_pro'` — billing is schema-only
and there is no admin grant. Every gate above is currently closed for **every**
account, which is why call forwarding is dark. Tracked as `billing.subscriptions`
in the catalog; it blocks the whole consolidation pass.
