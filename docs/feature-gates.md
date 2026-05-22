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
| Performance dashboard tab | [`apps/web/src/components/features/dashboard/PerformanceTab.tsx`](../apps/web/src/components/features/dashboard/PerformanceTab.tsx) — render the upsell card when `tier !== 'creator_pro'`; the tab nav entry in [`apps/web/src/config/navigation.ts`](../apps/web/src/config/navigation.ts) stays visible for discovery. | `tier` | Planned |
| Voice isolation on reply audio | [`functions/src/triggers/replies.ts`](../functions/src/triggers/replies.ts) — already gated by `VOICE_ISOLATION_TIERS = new Set(["creator_pro"])` against the *prompt author's* tier. | `tier` | **In place** (pre-existing precedent) |
| Call forwarding — dedicated number ("paid" tier) | [`apps/web/src/components/features/user/CallForwardingSetup.tsx`](../apps/web/src/components/features/user/CallForwardingSetup.tsx) — already gates "Dedicated Number" wizard step on `config.tier === 'paid'` (call-forwarding-record-specific tier, not user tier). | n/a | **In place** (different gate dimension; included for completeness) |
| Organizations (create + manage) | Two surfaces: (a) **API layer** — `POST /api/v1/organizations` in [`apps/core-api/src/adapters/inbound/rest/organizations.ts`](../apps/core-api/src/adapters/inbound/rest/organizations.ts) returns 403 with `code: 'TIER_REQUIRED'` when viewer's `tier !== 'creator_pro'` (mirrors the existing `Insufficient permissions` 403 pattern via `errorEnvelope(c, ..., { code })`); (b) **Client layer** — header dropdown in [`apps/web/src/components/layout/OrgContextSwitcher.tsx`](../apps/web/src/components/layout/OrgContextSwitcher.tsx) gates the "Create new organization" affordance, and the org-creation form surfaces the upsell. Org-detail / member-management pages (existing-org owners) stay open regardless of tier — gating is only on creation, not on continued use of orgs you already own. | `tier` | Planned |

## Future additions go below

Add an entry the moment you build a feature that *should* be gated but is shipping ungated for the build-up. Include the file path and the precise behaviour the gate should change so the consolidation PR is mechanical.

## Consolidation checklist (pre-beta)

When the gating pass is run:

1. Walk this table top-to-bottom.
2. For each `Planned` entry, add the gate code at the listed surface.
3. Add the upsell / "available on Creator Pro" copy. Mirror the visual register from the pricing page so all gates feel like the same product surface, not a patchwork.
4. Add one E2E happy-path test per gate (free user → upsell renders; creator_pro user → feature renders).
5. Flip Status to `In place` and link the consolidating PR.
