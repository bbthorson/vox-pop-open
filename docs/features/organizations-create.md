---
status: draft
last_validated: 2026-08-13
---

# Organizations

Shared inbox, team members, invites, and role-based permissions for a group
working on one show together.

**Catalog entry:** `organizations.create` · **Creator Pro (intended)** · rationale: `willingness_to_pay`

## Where it's accessed

- API:
  [`organizations.ts`](../../apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts)
  over
  [`packages/hosted/services/organizations.ts`](../../packages/hosted/services/organizations.ts)
- apps/web has org *context switching*, a *public org profile*, and a settings
  org reference — but **no create/manage UI**

## Blocked twice over

### 1. No UI for a client gate to attach to

The create + manage surface doesn't exist. There is nothing to render an upsell
in front of.

### 2. The record default fights the gate

`createOrganization` mints new orgs at `tier: 'business'` — the entry *paid* org
tier — because the field was added before billing existed and needed a
provisional value. So every org is born paid.

Gating creation while the created object defaults to a paid tier is incoherent:
the gate would stop free users from making an org that, if made, would claim to
be on a business plan. **Flip the default to `free` before building the gate.**
Tracked in [`docs/tech-debt.md`](../tech-debt.md) as org tier billing
reconciliation.

## The intended gate

Gate *creation* on the creator's **user** tier (`tier === 'creator_pro'`) at
`POST /api/v1/organizations`. The org's own `org-tier` then governs org-level
paid features once billing exists.

Note these are two different tier vocabularies:
`UserRecord.tier` is `free | creator_pro`; `OrganizationRecord.tier` is
`free | pro | business | enterprise`. A third, `CallForwardingConfig.tier`
(`free | paid`), means something else again — see
[call forwarding](telephony-call-forwarding.md).

## Decide before the consolidation pass

Either build the create/manage UI, flip the record default, and add the API tier
check — or drop this row until orgs are on a roadmap. It has been "blocked on UI"
since the 2026-06-06 Phase-2 audit.

## Ties into

`identity.public-profile` (orgs get one too).
