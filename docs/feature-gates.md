---
status: active
last_validated: 2026-08-09
---

# Feature gates

Tracking list for paid / plan-tier gating that will land in one consolidated pass before public beta. Features ship **ungated** during the build-up; the gates go in last, against this list, so the gating code lives in a small number of well-known places rather than scattered through feature commits and drifting between them.

## Conventions

- **Gate type — `tier`**: viewer's `tier` from `ProfileViewSelfSchema` (`'free' | 'creator_pro'`). Read via `authenticatedApi.get<ProfileViewSelf>('/users/me')`. The free tier is the default; `creator_pro` unlocks paid features.
- **Gate type — `org-tier`**: organization's tier from `OrganizationRecordSchema` (`'free' | 'pro' | 'business' | 'enterprise'`). Read via `/organizations/:id` for the current org context. Used when a feature is unlocked by the *org* paying, not the individual.
- **Gate type — `flag`**: a named boolean flag (not yet introduced). Reserved for finer-grained gating that doesn't map cleanly to a plan tier — alpha access, A/B rollouts, internal-only tools.

When the consolidation PR lands, prefer `tier` gates by default. Use `flag` only when there's a real reason the gate can't be derived from billing state.

## Registry

| Feature | Surface | Gate type | Status |
| :--- | :--- | :--- | :--- |
| Performance dashboard tab | Feature is **shipped + ungated** at [`apps/web/src/components/features/dashboard/PerformanceTab.tsx`](../apps/web/src/components/features/dashboard/PerformanceTab.tsx). The gate work itself is what's pending: render the upsell card when `tier !== 'creator_pro'`; the tab nav entry in [`apps/web/src/config/navigation.ts`](../apps/web/src/config/navigation.ts) stays visible for discovery. | `tier` | Planned (feature shipped, gate pending) |
| Voice isolation on reply audio | **Gone — the code was deleted 2026-07-21.** This row used to cite `functions/src/triggers/replies.ts`, where `VOICE_ISOLATION_TIERS = new Set(["creator_pro"])` gated isolation against the *prompt author's* tier. That whole dead Firestore-trigger cluster (`triggers/replies.ts` + `voiceIsolationService.ts`) was removed once reply audio processing moved to Antiphony's enrichment pipeline; there is no voice-isolation gate in code today. If reply-audio enhancement is ever tier-gated again, it attaches to the BFF `runReplyEnrichment` path, not to a `functions/` trigger. | `tier` | **Removed** (precedent deleted with the dead trigger cluster) |
| Call forwarding — dedicated number ("paid" tier) | [`apps/web/src/components/features/user/CallForwardingSetup.tsx`](../apps/web/src/components/features/user/CallForwardingSetup.tsx) — already gates "Dedicated Number" wizard step on `config.tier === 'paid'` (call-forwarding-record-specific tier, not user tier). **Provisioning is switched OFF as of 2026-07-28** — this is a cost kill-switch, not a tier gate: every dedicated number is a real recurring Twilio purchase (~$1.15/mo) that must be released by hand, and a mis-click buys one immediately. Two halves, flip BOTH to re-enable: `DEDICATED_NUMBERS_ENABLED` in the component (greys the affordance out and hides the failed-state "Upgrade" button, which would otherwise delete a working config before navigating), and `TELEPHONY_DEDICATED_NUMBERS_ENABLED` on the telephony Cloud Run service, which 503s a `tier: 'paid'` setup regardless of what the browser sends. The env var is the enforcing half — the button is client-side. Free tier is unaffected. | n/a | **In place** (different gate dimension; included for completeness) + **provisioning disabled** pending telephony launch testing |
| One live prompt (free tier) | **Under review as of 2026-08-09 — likely superseded, and still not enforced anywhere.** The 2026-07-19 plan: free users get **one prompt with `status: 'live'` at a time**, one limit shared across voicemail routing and the public prompt page (same prompt lifecycle), with `creator_pro` unlocking multiple. **The likely replacement is to gate voicemail itself behind a paid monthly number**, in which case prompt count stops being a paid dimension at all. That is the more defensible of the two gates: a phone number is a real recurring cost (~$1.15/mo — see the dedicated-number row above), whereas a second live prompt costs nothing to serve, so a prompt-count cap was a pure willingness-to-pay lever with no cost story behind it. **Do not build the prompt-count gate until this is settled.** If it is dropped, two things follow: the keypad extension menu stops being a paid dependent and becomes generally useful, and the create-prompt upsell has nowhere to attach. If it survives, the enforcement point is unchanged — **server-side in the BFF** at [`apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts): `POST /api/v1/prompts` (create) and the un-archive path of `PATCH /api/v1/prompts/{postId}/status`, counting the viewer's live prompts and returning 403 with an upsell `code`. Either way there is no grandfathering question — there are no live free users pre-beta. Note the client side is already gate-agnostic: apps/mobile's create-prompt flow quotes whatever 403 this returns verbatim (`describeCreatePromptError` in [`create-prompt-flow.ts`](../apps/mobile/src/lib/create-prompt-flow.ts)), so **whichever gate lands here needs no client change**. **The extension menu UI (2026-08-09) is unaffected either way** — `KeypadExtensions` in [apps/web](../apps/web/src/components/features/user/settings/KeypadExtensions.tsx) and [apps/mobile](../apps/mobile/src/components/settings/KeypadExtensions.tsx), over `PUT /api/v1/users/me/voicemail/extension`, is rendered for every account and states the ≥2-prompt limitation in its own copy as a *product fact* (a menu needs two things to choose between) rather than as a tier gate; **it is not an enforcement point** and should not become one. | `tier` (if kept) | **Under review** — likely superseded by the paid-number gate (2026-08-09); never built |
| Organizations (create + manage) | **Blocked on UI; API also ungated.** `POST /api/v1/organizations` in [`apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts`](../apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts) has **no tier check** today — there is no `TIER_REQUIRED` / `creator_pro` gate anywhere in the BFF (verified in the 2026-06-06 Phase-2 audit; the `createOrganization` service in [`packages/hosted/services/organizations.ts`](../packages/hosted/services/organizations.ts) even defaults new orgs to `tier: 'business'` — see the billing-reconciliation note in [`docs/tech-debt.md`](./tech-debt.md)). This is consistent with the ship-ungated policy, but means **both** the API gate and the UI gate are pending. Apps/web has org *context switching*, *public org profile*, and *settings org reference*, but **the create + manage UI doesn't exist yet** — there's no surface for the client gate to attach to. The intended gate, when the consolidation pass runs: gate *creation* on the creator's **user** tier (`tier === 'creator_pro'`); the org's own `org-tier` then governs org-level paid features once billing exists. Decide before the consolidation pass: either build the org create/manage UI + add the API tier gate (per this entry), or remove this entry until the UI is on a roadmap. | `tier` | Blocked (no UI; API ungated) |

## Consumer call app (planned — see [`specs/future/mobile-app.md`](../specs/future/mobile-app.md))

These are **not built yet**; they're recorded here so the consumer-app build ships ungated and the
gates land in the consolidation pass like everything else. The dedicated-number gate already has a
precedent (the call-forwarding row above), which these mirror.

| Feature | Surface | Gate type | Status |
| :--- | :--- | :--- | :--- |
| Dedicated number (consumer) | Same `CallForwardingConfig.tier === 'paid'` dimension as the existing call-forwarding row, surfaced in the consumer mobile onboarding (`apps/mobile`). | n/a (record tier) | Planned (reuses existing gate dimension) |
| Capture-all calling | The Phase-2 capture-all mode in `apps/mobile` (unconditional forwarding / give-out-a-number / native screening). Free tier = missed-call rewrite only; paid unlocks capture-all. **The screening-allowlist data model + CRUD (BFF `GET/POST/PATCH/DELETE /api/v1/users/me/screening`) shipped ungated 2026-06-06** — storing/editing rules is free; the gate is on the *behavioral* evaluation (allow/screen ring-through), which only exists at capture-all. | `tier` | Planned (storage shipped ungated; behavioral gate lands with capture-all — see [`specs/future/mobile-app.md`](../specs/future/mobile-app.md) § 2, § 6) |
| Scheduled callbacks | The A↔B↔Vox Pop bridge — every callback is up to three Twilio legs, a real cost vector. Gate the *propose/schedule* affordance. See [`specs/future/callback-scheduling.md`](../specs/future/callback-scheduling.md) § 6. | `tier` | Planned (design-only this round) |

## Future additions go below

Add an entry the moment you build a feature that *should* be gated but is shipping ungated for the build-up. Include the file path and the precise behaviour the gate should change so the consolidation PR is mechanical.

## Consolidation checklist (pre-beta)

When the gating pass is run:

1. Walk this table top-to-bottom.
2. For each `Planned` entry, add the gate code at the listed surface.
3. Add the upsell / "available on Creator Pro" copy. Mirror the visual register from the pricing page so all gates feel like the same product surface, not a patchwork.
4. Add one E2E happy-path test per gate (free user → upsell renders; creator_pro user → feature renders).
5. Flip Status to `In place` and link the consolidating PR.
