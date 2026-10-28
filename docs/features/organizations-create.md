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
- apps/web has org *context switching*, a *public org profile*, and a
  memberships list in personal settings — but **no create/manage UI**. That UI
  is the org's own settings, not a row in a person's
  (`specs/organizations.md` § 11)

## Blocked twice over

### 1. No UI for a client gate to attach to

The create + manage surface doesn't exist. There is nothing to render an upsell
in front of.

### 2. The record default fought the gate — **fixed 2026-08-13**

`createOrganization` used to mint new orgs at `tier: 'business'` — the entry
*paid* org tier — because the field was added before billing existed and needed
a provisional value. So every org was born paid.

Gating creation while the created object defaults to a paid tier is incoherent:
the gate would stop free users from making an org that, if made, would claim to
be on a business plan. The default is now `free`, in both
[`organizations.ts`](../../packages/hosted/services/organizations.ts) and
`OrganizationRecordSchema`. Billing promotes an org off `free`; nothing else
should.

**Orgs created before the flip still carry `business`** and there is no signal
separating them from an org that actually paid (none has). That backfill must
happen before any org-tier gate reads the field — tracked in
[`docs/tech-debt.md`](../tech-debt.md) as org tier billing reconciliation.

## The intended gate

Gate *creation* on the creator's **user** tier (`tier === 'creator_pro'`) at
`POST /api/v1/organizations`. The org's own `org-tier` then governs org-level
paid features once billing exists.

Note these are two different tier vocabularies:
`UserRecord.tier` is `free | creator_pro`; `OrganizationRecord.tier` is
`free | pro | business | enterprise`. A third, `CallForwardingConfig.tier`
(`free | paid`), means something else again — see
[call forwarding](telephony-call-forwarding.md).

## Decide

The consolidation pass ran on 2026-08-13 and left this row **ungated** — not as
an oversight, but because a gate needs a surface and there is still no
create/manage UI to put one in front of. Blocker 2 was cleared in that pass, so
what remains is exactly one thing: the UI, and then `requireCreatorPro()` on
`POST /api/v1/organizations` (the BFF now has that middleware —
[`require-tier.ts`](../../apps/vox-pop-api/src/middleware/require-tier.ts)).

The honest alternative is still on the table: drop this row until orgs are
actually on a roadmap. It has been "blocked on UI" since the 2026-06-06 Phase-2
audit, and a paid feature nobody can reach is a claim, not a product.

## Ties into

`identity.public-profile` (orgs get one too).
