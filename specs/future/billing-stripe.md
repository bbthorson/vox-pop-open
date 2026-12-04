---
status: draft
last_validated: 2026-08-13
---

# Stripe billing — making Creator Pro purchasable

> **Status:** Design, not built. No Stripe code, keys, or webhook exists in the
> tree today.
>
> **What this unblocks:** every paid gate in [`docs/features.yaml`](../../docs/features.yaml)
> is enforced and working, and `UserRecord.tier` has exactly one writer — but that
> writer is an operator running a shell script. There is no way for a customer to
> buy anything. This spec closes that, and only that.
>
> **Scope:** the individual `creator_pro` track only. Org billing
> (`business`/`enterprise`) is explicitly deferred — see § 10.

## 1. What already exists

This is an **assembly**, not a build. Five of the pieces are already in place,
which is why this spec is mostly about wiring rather than invention.

| Piece | Where | State |
| :--- | :--- | :--- |
| The tier field | `UserRecordSchema.tier` (`free \| creator_pro`) | ✅ Shipped |
| Provenance | `tierSource` / `tierGrantedAt` / `tierGrantedBy` | ✅ Shipped — **`tierSource` already has a `'stripe'` member** |
| The only writer | `setUserTier()` in `user-identity-write.ts` | ✅ Shipped |
| Server gates | `requireCreatorPro()` in the BFF + telephony | ✅ Shipped |
| Client upsell | `FeatureUpsell`, `useViewerTier` | ✅ Shipped |
| Marketing copy | `apps/public/src/copy/plans.ts` | ⚠️ `comingSoon: true`, no price |
| **Purchase** | — | ❌ **This spec** |

`tierSource: 'stripe'` was put in the enum when the schema landed precisely so
that this work doesn't need a migration. Read the docblock on `tierSource` in
[`records.ts`](../../packages/shared/types/records.ts) before touching the
schema — in particular § 6 below on why there is deliberately **no `expiresAt`**.

## 2. The decision to make first: where does Stripe live?

[`specs/data-separation.md`](../data-separation.md) § 5 reserves
`apps/billing/` (tier 2) for "Stripe + subscriptions, when monetization goes
live", and there is an `extract-tier-2-service` skill that names this exact case.

**Recommendation: build it in the BFF (`apps/vox-pop-api`) first, and record the
extraction trigger.** Run the same five criteria that justified splitting
telephony:

| Criterion (§ 5) | Telephony | Billing |
| :--- | :--- | :--- |
| External dependency with own creds + webhook signature | ✅ | ✅ Stripe |
| Latency budget (sub-second, can't share a pool) | ✅ TwiML | ❌ Checkout redirect is a normal request |
| Bursty load needing independent autoscaling | ✅ Viral prompt | ❌ Billing traffic is tiny |
| Security boundary (public webhook endpoint) | ✅ | ✅ |
| Independent deploy cadence | ✅ Hotfixes | ⚠️ Marginal |

Two and a half out of five. Billing is **low-volume, latency-insensitive, and
tightly coupled to `users/{uid}`** — which the BFF already owns and
`apps/billing` would have to reach back into over HTTP. A separate deployable
here buys a security boundary and costs a network hop on every tier read plus a
second service to operate, for a feature with maybe ten writes a day at launch.

**The extraction trigger to record in `docs/tech-debt.md`:** split to
`apps/billing/` when *either* org billing lands (§ 10 — a second, more complex
product surface) *or* billing deploys start blocking on BFF deploys. Not before.

> If you disagree and build `apps/billing/` now, everything below still applies
> — the routes move, the contract doesn't. Use the `extract-tier-2-service`
> skill and note that the tier write must still go through `setUserTier`, which
> would then be an HTTP call rather than a function call.

## 3. Schema

Add to `UserRecordSchema` (`packages/shared/types/records.ts`), all optional so
no migration is needed:

```ts
/**
 * Stripe customer id. Written on first checkout and never cleared — a
 * cancelled customer who resubscribes must reuse it, or they become two
 * customers in Stripe's dashboard and their history splits.
 */
stripeCustomerId: z.string().optional(),
/**
 * Current subscription id. Cleared on terminal cancellation.
 */
stripeSubscriptionId: z.string().optional(),
/**
 * Mirror of Stripe's subscription status. NOT the gate — `tier` is.
 * Stored so support can answer "why is this account free" without opening
 * the Stripe dashboard, and so a `past_due` account can be shown a
 * "payment failed" banner while its tier is still `creator_pro`.
 */
subscriptionStatus: z
    .enum(['active', 'trialing', 'past_due', 'canceled', 'unpaid', 'incomplete'])
    .optional(),
/** When the current period ends — for "your plan renews on…" copy. */
currentPeriodEnd: TimestampSchema.optional(),
/**
 * Set when the user has cancelled but the paid period hasn't elapsed.
 * They keep `tier: 'creator_pro'` until it does.
 */
cancelAtPeriodEnd: z.boolean().optional(),
```

> **Name collision warning.** `OrganizationRecordSchema` already has
> `stripeCustomerId` and `subscriptionStatus` for the org track. These are
> different fields on a different record for a different payer. Do not factor
> them into a shared sub-schema "to avoid duplication" — that is how
> `UserRecord.tier` and `CallForwardingConfig.tier` became the same word for
> different things (see § 9).

**`subscriptionStatus` must never be read by a gate.** Gates read `tier`. This
field is diagnostic and copy-driving only. Enforce by convention and code
review; a gate reading two fields is a gate with two answers.

## 4. Routes (`apps/vox-pop-api`)

New file: `src/adapters/inbound/rest/billing.ts`, mounted at `/api/v1/billing`.

### `POST /api/v1/billing/checkout` — start a purchase

- **Auth:** `requireAuth()`. **Rate limit:** `RATE_LIMITS.write`.
- **Body:** `{ interval: 'month' | 'year' }`
- **Response:** `{ url: string }` — the Stripe Checkout Session URL; the client
  does `window.location.href = url`.
- **Behaviour:** find-or-create the Stripe customer for `viewerUid`, persist
  `stripeCustomerId` if newly created, then create a Checkout Session with
  `client_reference_id: uid` **and** `metadata: { uid }`.

  > Set **both**. `client_reference_id` is the documented field, but it is
  > absent from some webhook event shapes; `metadata.uid` survives onto the
  > subscription object. The webhook resolves the uid from Stripe's customer id
  > first and falls back to metadata — never from anything the browser sent.

- **Refuses** when the viewer is already `creator_pro` (409). Otherwise a
  double-click buys two subscriptions.

### `POST /api/v1/billing/portal` — manage / cancel

- **Auth:** `requireAuth()`. **Rate limit:** `RATE_LIMITS.write`.
- **Response:** `{ url: string }` — a Stripe Billing Portal session.
- **Deliberately not gated on tier.** A `past_due` or `canceled` user needs the
  portal *most*. This is the "gate the spend, not the teardown" rule from
  [`docs/feature-gates.md`](../../docs/feature-gates.md) applied to billing
  itself: never make cancelling or fixing a card harder than buying.
- Use the portal rather than building cancel/update-card/invoice-history UI.
  Stripe hosts it, it handles SCA and dunning, and it is the single biggest
  scope saving available here.

### `POST /api/v1/billing/webhook` — Stripe → us

- **Auth:** **none of the normal kind.** Not `requireAuth()`, not
  `requireSystemAuth()`. Verified by Stripe's signature over the **raw body**.
- **Rate limit:** none — rate-limiting your payment processor drops revenue
  events. Stripe retries, but do not rely on that.

**Signature verification is the entire security boundary.** Model it on
[`apps/telephony/src/middleware/twilio-signature.ts`](../../apps/telephony/src/middleware/twilio-signature.ts),
which already establishes the house pattern including the fail-closed behaviour
when the secret is unset. Two Hono-specific traps:

1. **Raw body.** `stripe.webhooks.constructEvent` needs the exact bytes. Use
   `await c.req.text()` and verify *before* any JSON parsing. A route that
   parses first and re-serialises will fail verification on unicode and key
   ordering.
2. **Mount before any body-consuming middleware**, or the stream is already
   drained.

Events to handle:

| Event | Action |
| :--- | :--- |
| `checkout.session.completed` | Resolve uid → `setUserTier(uid, 'creator_pro', 'stripe')`, store subscription id |
| `customer.subscription.updated` | Mirror status/period fields; downgrade if status became terminal |
| `customer.subscription.deleted` | `setUserTier(uid, 'free', 'stripe')`, clear subscription id |
| `invoice.payment_failed` | Mirror `past_due`. **Do NOT downgrade** — see § 5 |

Ignore everything else with a `200`. A `4xx` on an unhandled event type makes
Stripe retry forever and lights up the dashboard.

**Idempotency is mandatory, not optional.** Stripe delivers at-least-once and
will replay on any non-2xx. The BFF already has
[`lib/idempotency.ts`](../../apps/vox-pop-api/src/lib/idempotency.ts) — but it
is keyed by `uid` + header and assumes an authenticated caller, so it does not
fit as-is. Either generalise it or add a small `stripe_events/{event.id}`
collection checked before processing. Getting this wrong double-processes a
subscription change; getting it *very* wrong on a replayed
`subscription.deleted` downgrades a paying customer.

## 5. Downgrade policy — the decision that matters most

**A failed payment must not immediately revoke the tier.**

`invoice.payment_failed` fires on an expired card, a bank decline, a temporary
hold. Stripe's dunning then retries for days. Downgrading on the first failure
means a customer whose card expired loses their phone hotline — a *live carrier
redirect* — before they have been told anything is wrong.

The rule:

- `past_due` / `unpaid` → **keep `tier: 'creator_pro'`**, mirror the status,
  show a persistent banner linking to the portal.
- `canceled` / `deleted` (Stripe has given up, or the user cancelled and the
  period elapsed) → **downgrade**.
- `cancelAtPeriodEnd: true` → keep the tier until the period actually ends.
  Stripe sends `subscription.deleted` at that point; that is the downgrade
  signal, not the cancellation click.

Downgrading writes `tierSource: 'stripe'` — the same provenance field — so a
support question ("why is this account free?") is answerable from the record
alone.

> **Telephony has a real-world consequence here.** A downgraded account with a
> dedicated number still has a Twilio number costing ~$1.15/mo, and a carrier
> forwarding rule pointing at it. Deciding what happens to that number on
> downgrade — release it? park it? grace period? — is **out of scope for this
> spec** but must be answered before the first cancellation. Log it as a
> follow-up; do not silently release a number someone gave out publicly.

## 6. No expiry, still

`tierSource`'s docblock explains why there is deliberately no `expiresAt` on
`UserRecord`, and Stripe does not change that argument: an expiry is only
correct if *every* read site applies it, and the first one that forgets grants
paid access indefinitely.

`currentPeriodEnd` above is **display copy, not an entitlement boundary**. The
tier flips when Stripe says it flips, via a webhook, through `setUserTier`. Do
not add "and `currentPeriodEnd > now`" to any gate.

## 7. The settings panel (`apps/web`)

### 7.1 The shared registry constrains this

`SETTINGS_SECTIONS` in [`packages/shared/types/settings.ts`](../../packages/shared/types/settings.ts)
is a **platform-agnostic descriptor registry read by both `apps/web` and
`apps/mobile`**. Adding billing means:

1. Add `'billing'` to `SettingsSectionIdSchema` (currently
   `['profile', 'account', 'calls', 'notifications', 'developers', 'organizations']`),
   and a `'plan'` group to `SettingsGroupIdSchema` and `SETTINGS_GROUPS`,
   between `calls` and `developers`. The section names it as its `group`.
2. Add `'credit-card'` to `SettingsIconKeySchema` — and to **both**
   `SETTINGS_ICONS` maps (`apps/web/.../settings/primitives.tsx` and
   `apps/mobile/src/components/settings-icons.ts`). The schema comment says
   adding a key without extending both maps is a type error, which is the point;
   expect mobile to fail typecheck until you do.
3. Add the section descriptor with `platforms: ['web']` initially.

> **Mobile picks this up automatically.** The registry is shared, so a section
> declared for `['web', 'mobile']` appears in the Expo app's settings list
> whether or not a screen exists behind it. Ship as `['web']` and widen it in the
> same change that builds the mobile screen. This is the one place where a
> careless edit to this spec's scope leaks into another app.

### 7.2 Where it goes

A new section at `/settings/billing`, following the exact shape of
`/settings/account`:

```
apps/web/src/app/(focus)/settings/billing/page.tsx     RSC: requireSession + requireProfile
apps/web/src/components/features/user/settings/BillingSettings.tsx
```

The RSC reads the profile through `serverProxy` (never `authenticatedApi` in an
RSC — see CLAUDE.md), passes `tier` + the Stripe mirror fields down, and the
client component owns only the two buttons that redirect to Stripe.

**Put it in its own section rather than a row inside Account.** Account is
"Bluesky sign-in, phone number, deletion" (API keys moved to Developers on
2026-12-04 for the same reason) — adding money to that list
makes it a junk drawer, and billing is the section people will deep-link to from
a failed-payment email.

### 7.3 What it renders

| State | UI |
| :--- | :--- |
| `free` | Plan summary + what Creator Pro adds + **Upgrade** → `POST /billing/checkout` |
| `creator_pro`, `active` | "Creator Pro · renews {currentPeriodEnd}" + **Manage billing** → portal |
| `creator_pro`, `past_due` | Same, plus a **destructive banner**: payment failed, fix it, portal link |
| `creator_pro`, `cancelAtPeriodEnd` | "Ends on {date}" + **Resume** → portal |
| `tierSource: 'manual_grant'` | "Creator Pro — granted by Vox Pop" and **no billing controls at all** |

That last row matters. Operator-granted accounts have no Stripe customer, so a
portal button would 500. Branch on `tierSource`, not on `tier`.

### 7.4 Return journey

Checkout redirects back to `/settings/billing?checkout=success`. **Do not treat
that redirect as proof of payment** — it is a browser URL the user can type. It
is a cue to poll: invalidate the `['viewer-tier']` React Query key and show a
brief "confirming your subscription…" state until `tier` flips. The webhook is
the source of truth and usually lands within a second or two.

This is also the moment `useViewerTier` earns its `refetchOnWindowFocus`.

## 8. Marketing copy (`apps/public`)

### 8.1 `plans.ts` — flip Creator Pro to purchasable

In [`apps/public/src/copy/plans.ts`](../../apps/public/src/copy/plans.ts),
the `creator_pro` entry currently carries `price: null`, `comingSoon: true`,
`badge: 'COMING SOON'`, `cta: 'Coming Soon'`, `ctaHref: null`, and a comment
saying exactly what to restore. Restore `price` / `monthlyPrice` / `annualPrice`
/ `period`, drop `comingSoon` and the badge, set `cta: 'Start Creator Pro'` and
`ctaHref` to the inbox billing page (`${APP_CONFIG.INBOX_BASE_URL}/settings/billing`).

> Point the CTA at **the settings page, not a checkout URL.** Checkout needs an
> authenticated session to attach the purchase to; sending a logged-out visitor
> straight at Stripe produces an orphan customer with no uid. Settings is behind
> auth and will bounce them through login first.

### 8.2 The feature list is currently a promise, and parts of it are false

This is the part to be careful about. `plans.ts` lists these under Creator Pro
as `included`:

| Listed feature | Reality |
| :--- | :--- |
| Dedicated phone hotline | **Provisioning is switched off** (`TELEPHONY_DEDICATED_NUMBERS_ENABLED=false`) |
| Studio-quality audio denoising | **No implementation exists** — `audio.voice-isolation` is `planned`; the ElevenLabs service was deleted 2026-07-21 |
| AI response summaries **& quotes** | Summaries/sentiment ship. **Key quote extraction does not exist** — flagged in `docs/features/enrichment-ai-metadata.md` |
| SMS reply-back from dashboard | Verify before launch; not in the feature catalog |
| Custom widget branding | Verify before launch; not in the feature catalog |
| CSV contact export | Verify before launch; `docs/tech-debt.md` § Data export says export doesn't exist |

**Charging for these while they are listed as included is the single biggest
risk in this spec** — it is materially different from the current state, where
the whole card says "Coming Soon" and promises nothing.

Before flipping the CTA, every row must be one of: (a) actually shipped,
(b) moved to `comingSoon(...)` — the helper already exists and renders as
roadmap, or (c) deleted from the list. Cross-check each against
[`docs/features.yaml`](../../docs/features.yaml), which is the machine-checked
source of truth for what exists.

`advancedAnalytics` deserves a specific mention: it is already
`comingSoon(FEATURES.advancedAnalytics)` in `plans.ts`, but the underlying
catalog row was reworked on 2026-08-13 — reply counts are **free for everyone**
and only the AI-derived signals are paid. The copy should not imply analytics is
a Creator Pro feature; it should fold into the AI summaries line.

### 8.3 Other copy surfaces

- `PricingTable.tsx` / `PricingPreview.tsx` render from `plans.ts` and need no
  change beyond what the data drives — but re-check the `comingSoon` branch at
  `PricingTable.tsx:209` still renders sensibly once one individual plan is
  purchasable and the org plans are not.
- The **`FeatureUpsell`** copy in `apps/web` should stay in sync with the plan
  card's language. It now links to `${PUBLIC_BASE_URL}/pricing` (absolute —
  `apps/web` is on `inbox.voxpop.audio` and has no `/pricing` route of its own).
  Consider pointing it at `/settings/billing` instead once purchase exists, so
  the journey is upsell → buy rather than upsell → marketing → back.
- Check the FAQ / footer on the marketing site for "free while in beta" style
  claims.

## 9. The `tier` trap, again

Four unrelated things are called `tier` or `plan`. This spec touches three of
them:

| Field | Values | Means |
| :--- | :--- | :--- |
| `UserRecord.tier` | `free \| creator_pro` | **what this spec sells** |
| `CallForwardingConfig.tier` | `free \| paid` | shared vs. dedicated *number* |
| `OrganizationRecord.tier` | `free \| pro \| business \| enterprise` | the org plan |
| `PlanId` (`plans.ts`) | `free \| creator_pro \| business \| enterprise` | marketing card ids |

`PlanId` and `UserRecord.tier` overlap on two members and diverge on two, which
makes them look interchangeable in a way they are not. **Do not** import
`PlanId` into billing logic or map it onto `UserRecord.tier` without an explicit
lookup. Conflating the first two already produced one bad PR; see
[`docs/feature-gates.md`](../../docs/feature-gates.md) § "Three unrelated things
are called `tier`". The `numberKind` rename that fixes the worst of it is
tracked in `docs/tech-debt.md`.

## 10. Explicitly out of scope

- **Org / team billing.** `business` and `enterprise` are a different payer, a
  different record, per-seat pricing, and `organizations.create` still has no
  UI. Deferred wholesale. `OrganizationRecord.tier` now defaults to `free`
  (fixed 2026-08-13) so it is at least no longer lying.
- **Proration, coupons, trials, tax.** Stripe supports all of them; none is
  needed for one plan at launch. Trials specifically add a `trialing` status
  path through § 5's downgrade policy — add it deliberately, later.
- **Annual billing**, if it complicates launch. The schema and the checkout body
  accommodate it; ship monthly first if it saves a week.
- **Dunning emails.** Stripe sends them. Do not build a second system.
- **Invoice history UI.** The Billing Portal has it.

## 11. Follow-ups this creates or unblocks

Both are already logged in [`docs/tech-debt.md`](../../docs/tech-debt.md) and
this work is their trigger:

1. **AI enrichment backfill on upgrade** — gating is ingest-side, so a free
   account's replies are never scored and *nothing re-scores them on upgrade*.
   Today every grant is manual, so the blast radius is one operator-chosen
   account. **The moment Stripe can flip the tier without a human, this becomes
   a customer-visible defect.** Ship the backfill in the same release, bounded.
2. **The upsell dead-end** — closes itself when § 8.1 lands.

New follow-up to log when this ships: **what happens to a dedicated Twilio
number on downgrade** (§ 5).

## 12. Definition of done

- [ ] A real card buys Creator Pro end-to-end in Stripe test mode, and `tier`
      flips via webhook — not via the redirect.
- [ ] Cancelling in the portal keeps access until the period ends, then
      downgrades.
- [ ] A failed payment shows a banner and does **not** revoke access.
- [ ] A replayed webhook event is a no-op (verify by re-sending from the Stripe
      CLI).
- [ ] An unsigned / wrongly-signed webhook is refused.
- [ ] A `manual_grant` account shows no billing controls and does not 500.
- [ ] Every `included` row on the Creator Pro card is verifiably true (§ 8.2).
- [ ] `billing.subscriptions` in `docs/features.yaml` moves to
      `status: shipped`, with `surfaces` updated. It is `paid: false` — billing
      is how you pay, not a thing you pay for — so it needs no gate.
- [ ] `docs/feature-gates.md` § "How an account becomes `creator_pro`" is
      updated: the grant script stops being the only path.
- [ ] `npm run lint && npm run typecheck && npm run test`.

## 13. Local development

Stripe CLI forwards webhooks to the BFF on :8091:

```bash
stripe listen --forward-to localhost:8091/api/v1/billing/webhook
stripe trigger checkout.session.completed
```

Keep `scripts/grant-tier.mjs` working after this ships. It is the escape hatch
when Stripe is down, the way to comp an account, and the only way to set up a
paid fixture in an emulator that has no Stripe. The seeded `dev-pro-user-001`
(`tierSource: 'manual_grant'`) is also the fixture for § 7.3's last row.
