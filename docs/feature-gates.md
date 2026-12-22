---
status: active
last_validated: 2026-12-22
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
| `willingness_to_pay` | No cost story — priced because it's valuable | **None.** Not allowed on an individual plan; on an organization plan only for a proprietary feature (§ Two tracks). All three the catalog ever held were dropped |

Every `willingness_to_pay` entry the catalog held was dropped rather than
built, which is the pattern this column exists to make visible:

- **`prompts.live-limit`** — capping free accounts at one live prompt. Proposed
  twice, built never; a second live prompt costs nothing to serve. Superseded by
  phone ingress, which has an actual bill.
- **`dashboard.prompt-analytics`** — "advanced analytics". Dropped 2026-08-13,
  because the panel was never one feature: reply counts are a stored counter
  with no marginal cost, while the sentiment and engagement numbers are
  `enrichment.ai-metadata` shown on a second surface, and they are gated there
  by `compute_cost`. Splitting it that way left counts free for everyone and
  removed the last gate with no invoice behind it.

- **`organizations.create`** — Creator Pro to create an org. Dropped
  2026-12-22: the org code is open source, so a self-hoster has orgs anyway,
  and the organization plans now have something honest to charge for instead
  (§ Two tracks).

Every paid entry now has a real bill.

## Two tracks: individual plans and organization plans

Decided 2026-12-22 with the open-core placement
([`specs/open-core-placement.md`](../specs/open-core-placement.md)). Vox Pop is
open core: everything an individual wants is open source, and new features only
a manager or executive wants may be proprietary.

- **Individual plans (Hobby, Creator Pro) charge for cost only.** Everything
  above holds: every gate is `recurring_cost` or `compute_cost`.
- **Organization plans (Business & Networks, Enterprise & Telecoms) may also
  charge for proprietary manager features** — custom roles, the audit log, SSO,
  org white-label, network reporting (the candidates are in the spec's § 6).
  That is the one place `willingness_to_pay` is legitimate, because the code
  itself is the product there. Those gates are `org-tier` gates on
  `OrganizationRecord.tier`, never `UserRecord.tier`.
- **An open feature is never gated for willingness to pay**, on any plan.
- **The way out is always free**: deleting, erasing, deactivating and exporting
  your own data.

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
> A fourth list, `PlanId` in [`plans.ts`](../apps/public/src/copy/plans.ts),
> matches none of them exactly. Conflating the first two is what produced the bad
> August 2026 PR. Renaming the call-forwarding field to
> `numberKind: 'shared' | 'dedicated'` is the fix. With Postgres, the former
> Firestore index blocker evaporated — call-forwarding data lives as JSONB on
> connectors. Tracked in [`docs/tech-debt.md`](tech-debt.md) §
> *`CallForwardingConfig.tier` → `numberKind`*.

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

There are two `requireCreatorPro()` implementations, and that is deliberate:

| Service | File | Resolves the viewer by |
| :--- | :--- | :--- |
| `apps/telephony` | [`verified-user.ts`](../apps/telephony/src/middleware/verified-user.ts) | asking the BFF over HTTP (no database access) |
| `apps/vox-pop-api` | [`require-tier.ts`](../apps/vox-pop-api/src/middleware/require-tier.ts) | verifying the session itself + reading profile from Postgres |

They cannot share a resolver, but they **must** share an answer: both build
`TierRequiredError` from `shared/types/features`, and both suites assert the 403
body parses against `TierRequiredErrorSchema`. Two gates that answer differently
are worse than one gate — a client then has to implement two upsell paths and
will get one of them wrong.

On the client, [`FeatureUpsell`](../apps/web/src/components/features/billing/FeatureUpsell.tsx)
is the single surface every gate renders, and
[`useViewerTier`](../apps/web/src/hooks/use-viewer-tier.ts) is how a component
knows to render it *before* a flow rather than after. Note that hook is **copy,
not a gate** — enforcement is always the server.

## The consolidation pass ran

Features shipped **ungated** during the build-up, with the gates landing in one
consolidated pass rather than scattering through feature commits. That pass ran
on 2026-08-13. `UNGATED_PENDING_CONSOLIDATION` in
`packages/shared/types/features.test.ts` is now **empty**, which means the
enforcement assertion checks every shipped paid row with no exemptions.

Where each gate ended up:

| Feature | Enforced at | Shape |
| :--- | :--- | :--- |
| `telephony.call-forwarding` | `apps/telephony/.../verified-user.ts` | `requireCreatorPro()` on the two routes that spend |
| `telephony.dedicated-numbers` | same | same, plus an independent cost kill-switch |
| `enrichment.ai-metadata` | `apps/vox-pop-api/src/lib/reply-enrichment.ts` | ingest-side skip — the LLM call never happens |
| `audio.voice-isolation` | `apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts` | `checkCreatorPro()` only when the body opts into `processing.denoise` (added 2026-09-24) |

`checkCreatorPro()` is the body-conditional form of `requireCreatorPro()`: same
resolver, same 403, for a route that is free by policy and only spends on an
opt-in. Refusing the whole route there would lock free accounts out of a free
feature.

No paid row is ungated.

### Checklist, for the next gate

1. Add the gate at the route that **spends**, server-side.
2. Add the row's `enforced_at` in [`docs/features.yaml`](features.yaml), and
   its plan in `FEATURE_REQUIRED_PLAN` (`packages/shared/types/features.ts`;
   a new `FeatureId` without one is a type error). If the feature has a
   settings row, set that row's `feature` in
   `packages/shared/types/settings.ts`: both hubs then print the plan over it
   from there, and `features.test.ts` fails if the link is missing or the row's
   "Soon" disagrees with the feature's status.
3. Render [`FeatureUpsell`](../apps/web/src/components/features/billing/FeatureUpsell.tsx)
   with the feature id — add its copy there, not at the call site.
4. Surface it *before* the flow (`useViewerTier`), and handle the server's
   `TIER_REQUIRED` at submit as well; the two can disagree when a plan lapses
   mid-session.
5. Add the test pair: free → refused/upsell; `creator_pro` → feature. The seeded
   `dev-pro-user-001` exists for this.
6. If the row was exempt, remove it from `UNGATED_PENDING_CONSOLIDATION`.

## How an account becomes `creator_pro`

Until 2026-08-13 the answer was "it can't" — nothing wrote `UserRecord.tier`, so
every gate was closed for every account and call forwarding was live but
unreachable. There is now one writer, and exactly one:

```
setUserTier()                                    ← the only writer
  └─ PUT /api/v1/system/users/:uid/tier          ← system-auth only
       └─ scripts/grant-tier.mjs                 ← the operator surface
```

```bash
node scripts/grant-tier.mjs --uid <uid> --tier creator_pro
node scripts/grant-tier.mjs --uid <uid> --tier free      # revoke
```

Locally, `dev-test-user-001` is seeded `free` and `dev-pro-user-001`
`creator_pro`; `/dev-login` signs in as either, which is what makes the standard
gate pair (free → upsell, pro → feature) runnable at all.

Three properties are worth keeping when this grows a UI:

- **It writes provenance, not just a tier.** `tierSource`, `tierGrantedAt`, and
  `tierGrantedBy` go with every write, so a mistaken grant stays
  distinguishable from a paid subscription. A direct database edit sets none
  of them.
- **It validates.** A hand-write can put `tier: 'paid'` in the doc — that's
  `CallForwardingConfig.tier`'s vocabulary, not `UserRecord`'s.
- **It's behind system-auth.** An endpoint a user can call to set their own tier
  is not a gate.

**Still missing: Stripe.** There is no self-serve purchase, so upgrading is an
operator action. `apps/admin` — not yet built — should call this endpoint rather
than reaching into the database directly, so it inherits the three properties above instead
of re-implementing them. Tracked as `billing.subscriptions`.
