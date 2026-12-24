---
status: active
last_validated: 2026-12-22
---

# Open-core placement: what is open, what is proprietary, what the hosted plans charge for

> **Status:** decided 2026-12-22 (§ 8). It sorts every Vox Pop feature by buyer, under Open
> Core Ventures' (OCV's) buyer-based open core
> ([handbook](https://handbook.opencoreventures.com/startup-manual/fundamentals/buyer-based-open-core)).
> The tree changes it called for landed with it (§ 7), except free denoise, which waits on
> Antiphony (§ 8, decision 3). No proprietary feature exists yet. The companion document for the platform is Antiphony's
> [`specs/open-core-placement.md`](https://github.com/bbthorson/antiphony/blob/master/specs/open-core-placement.md):
> Antiphony is open source plus a managed service, and **Vox Pop is the open-core product.**

## 1. The position in one paragraph

Everything an **individual** wants from Vox Pop is open source and stays open: capture, the inbox,
the CRM, prompts, transcription, export, identity, and running all of it yourself. What a
**manager or an executive** wants on top — governance, control, and reporting across a team or a
network — is where proprietary code can live, and only new code. The hosted plans at
`voxpop.audio` charge for two different things, and the doc keeps them apart: the **individual
plans pass through real costs** (phone lines, AI scoring, premium processing), exactly as
`docs/feature-gates.md` already requires; the **organization plans** may also charge for the
proprietary manager features, which is the one place a price without an invoice behind it is
legitimate.

## 2. Two axes, not one

Today "paid" in this repo means one thing: a hosted plan gate on `UserRecord.tier`. Open core adds
a second, independent question.

| Axis | Question | Values | Where it is recorded |
| :--- | :--- | :--- | :--- |
| **Source** | Can anyone read, run and change the code? | open (MIT) · proprietary (§ 6) | where the code lives |
| **Hosted plan** | On `voxpop.audio`, which plan turns it on? | Hobby · Creator Pro · Business · Enterprise | `paid` in `docs/features.yaml`, `apps/public/src/copy/plans.ts` |

The two are not the same. Call forwarding is open source **and** a paid hosted feature: the code is
free, the phone line is not. A proprietary feature is always paid on hosted, but an open feature
can be either.

## 3. Rules

1. **Nothing already published moves.** The repo is public under MIT (`LICENSE`) since 2026-12-23,
   when it moved to `bbthorson/vox-pop-open` with its history trimmed to 2026-04-12, so every built
   feature, the organization features included, stays open. Proprietary code only ever comes from
   new work. This is OCV's firmest rule and plain good faith: a fork of today's tree keeps
   everything in it anyway.
2. **Sort by buyer.** If an individual creator, a podcaster or a developer would want it, it is
   open. If it is only wanted by someone managing other people's work, or reporting on it upward,
   it may be proprietary. When unsure, open: OCV says misplacing a feature as open is cheaper to
   live with than misplacing it as proprietary.
3. **Individual plans charge for cost only.** `docs/feature-gates.md` § What earns a gate stays
   true for Hobby and Creator Pro: every gate has an invoice behind it (`recurring_cost`,
   `compute_cost`).
4. **The way out is always free.** Deleting, erasing, deactivating and exporting your own data are
   never gated on any plan.
5. **Open features depend only on open features.** Nothing free in Vox Pop may need proprietary
   code, here or in Antiphony.
6. **The contract stays open.** `packages/shared`, the lexicons in `lexicons/`, the BFF's OpenAPI
   documents and the embed are MIT, including the routes of a proprietary feature. Only an
   implementation can be proprietary.

## 4. What actually costs money

The basis for rule 3, read from the subprocessor list in
[`partner-readiness.md`](drafts/partner-readiness.md) § 4 and the catalogue.

| Cost driver | Scales with | Weight | Plan today |
| :--- | :--- | :--- | :--- |
| Twilio dedicated numbers | numbers × months | **Recurring** (~$1.15/mo each) | Creator Pro includes one; extra and free-tier numbers charged separately |
| Twilio voice minutes, recordings, Lookup | calls | Moderate | Gated with call forwarding |
| Twilio Verify (SMS verification on capture) | verifications | Low, per use | **Free.** It protects the inbox, not the creator's reach |
| Outbound SMS (reply-back, caller invites) | messages | Moderate | Creator Pro (200/mo) |
| AI scoring, Clef on Workers AI | replies | Low to moderate | Creator Pro |
| Antiphony premium processing (ElevenLabs denoise) | audio minutes | **High**, vendor-priced | Creator Pro |
| Antiphony standard processing (trim, waveform, mp3, Whisper transcription, RNNoise denoise) | audio minutes | Low | Free, inside Antiphony's hosted allowance |
| Antiphony storage | GB-months | **Grows without bound** | Free today; `specs/positioning.md` § 7 (retention) is the open answer |
| Neon, R2, push, Worker requests | records, requests | Negligible per user | Free |

## 5. Placement catalogue

Every entry in `docs/features.yaml` that is shipped, building or planned, sorted by buyer.
**Every row is open source today.** "Hosted" is the plan that turns it on at `voxpop.audio`.

### Capture

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Web voice replies (`capture.web-recording`) | individual | open | Free |
| Prompt captions (`capture.prompt-captions`) | individual | open | Free |
| Website widget (`capture.embed-widget`) | individual | open | Free |
| Widget colours and logo (`capture.embed-branding`, planned) | individual | open | Free. Hiding "powered by Vox Pop" is org white-label (§ 6) |
| SMS verification on capture (`capture.sms-verification`) | individual | open | Free |
| AT Protocol sign-in on capture (`capture.atproto-sign-in`) | individual | open | Free |

### Telephony

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Call forwarding (`telephony.call-forwarding`) | individual | open | Creator Pro — `recurring_cost` |
| Dedicated numbers (`telephony.dedicated-numbers`) | individual | open | Creator Pro includes one — `recurring_cost` |
| IVR door, voicemail to reply (`telephony.ivr-door`) | individual | open | Free |
| Answer in the app, SIP (`telephony.sip`, planned) | individual | open | Follows the line it answers |
| Capture-all calling (`mobile.capture-all-calling`, planned) | individual | open | Creator Pro — `recurring_cost` |
| Scheduled callbacks (`mobile.scheduled-callbacks`, planned) | individual | open | Creator Pro — `recurring_cost` |

### Audio and enrichment

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Transcription (`enrichment.transcription`) | individual | open | **Free by policy** (`specs/positioning.md` § 5) |
| Silence trim (`audio.silence-trim`) | individual | open | Free |
| Noise removal (`audio.noise-removal`) | individual | open | Free: RNNoise, on prompts and replies (decision 3) |
| Voice isolation (`audio.voice-isolation`) | individual | open | Creator Pro (ElevenLabs, `compute_cost`), on prompts and on replies to them |
| AI reply scoring (`enrichment.ai-metadata`) | individual | open | Creator Pro — `compute_cost` |
| Share video (`enrichment.social-video`) | individual | open | Free |

### Prompts, inbox and CRM

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Prompts, sharing, unlisted (`prompts.*`) | individual | open | Free |
| Reply inbox (`inbox.replies`) | individual | open | Free |
| Private reply spaces (`inbox.reply-spaces`) | individual | open | Free |
| Bulk audio export (`inbox.bulk-export`) | individual | open | **Always free** (rule 4) |
| Contact export, CSV (`crm.contact-export`, planned) | individual | open | **Always free** (rule 4) |
| Inbound audio webhooks (`inbox.inbound-webhooks`) | individual (developer) | open | Free |
| Call screening (`inbox.screening`) | individual | open | Free |
| Prompt analytics and reach (`dashboard.*`) | individual | open | Free |
| Listener CRM, replier identities, relationship prompts (`crm.*`) | individual | open | Free |
| Developer docs, public API (`developers.docs`) | individual (developer) | open | Free. Rate-limited, not gated |
| Post to the Atmosphere (`atmosphere.posting`) | individual | open | Free |

### Identity and the way out

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| AT Protocol identity, phone number, public profile (`identity.*`) | individual | open | Free |
| Reply deletion, deactivation, erasure (`identity.reply-deletion`, `identity.account-deactivation`, `identity.account-erasure`) | individual | open | **Always free** (rule 4) |

### Organizations

All of this is built and published, so rule 1 keeps it open, even though some of it reads as a
manager feature under OCV's test.

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Create an org, its DID and public profile (`organizations.create`) | small team | open | Free (decision 2) |
| Members and the three fixed roles: member, admin, owner (`specs/organizations.md` § 3) | small team | open | With the org |
| Org prompts, shared audience, notes and tags, member reply access | small team | open | With the org |
| An org's own Atmosphere Group (`organizations.atmosphere-group`) | small team | open | With the org |

### Operating the service

| Feature | Buyer | Source | Hosted |
| :--- | :--- | :--- | :--- |
| Operator console, content reports (`admin.*`) | operator of a deployment | open | Not a customer feature: it is how anyone, Vox Pop or a self-hoster, runs the service |
| Subscription billing (`billing.subscriptions`) | operator | open | Infrastructure |

**Result: every feature that exists today is open, and every paid hosted gate on it is a cost
pass-through.** That is already the shape OCV recommends for the individual tiers. What Vox Pop
lacks is the other half: the proprietary manager features that give the organization plans
something to sell beyond costs at a larger scale.

## 6. The proprietary list: candidates, none built

These are the Business & Networks and Enterprise & Telecoms promises in `plans.ts`, plus what
`specs/positioning.md` § 3 says a network actually buys ("the record, not the recording"). Each is
proprietary **if built**, and none should be built ahead of a customer asking.

| Candidate | Buyer | Why it is not individual | Promised today |
| :--- | :--- | :--- | :--- |
| **Custom roles and per-prompt permissions** beyond member/admin/owner | manager | Only exists to control other people | `rolePermissions` |
| **Audit log** of who heard, exported, unlisted or erased which reply | manager, compliance | Oversight of a team | — |
| **SSO / SAML and SCIM provisioning** for an org's staff | IT, executive | Sign-in for an individual is AT Protocol and stays open | `ssoSaml` |
| **Org white-label**: custom domain and branding on public pages | executive (brand) | The brand is the org's, not a person's | `orgBranding`, `domainVerification` |
| **Network reporting** across shows and orgs: audience rollups, segments, sell-through | executive (network) | Reporting upward across many spaces | — (Creator Pro's "Advanced analytics" line was removed, decision 6) |
| **Ad-platform audience sync** (Meta, Google) | executive (revenue) | Monetising an audience at network scale. Also the heaviest consent question in the catalogue | `adIntegrations` |
| **Org-level retention policies and legal hold** | compliance | Policy over other people's replies | — |
| **Org-level consent and release management** (`drafts/partner-readiness.md` § 7) | legal | The partner, not the creator, is the licensee | — |
| **Dedicated tenant infrastructure** | executive (carrier) | Isolation and SLAs, sold as operations | `dedicatedTenant` |

Dedicated infrastructure is the Enterprise rung, and it is a service more than code: the
self-hosting rung below it stays free (`specs/positioning.md` § 5, "The open-core rung").

### How proprietary code would live

- **One repo, one directory.** A top-level `proprietary/` (packages under it, imported by the BFF
  and web apps through an interface the open code owns), with its own `LICENSE`. OCV recommends
  its source-available OCVSAL: readable, modifiable, not usable in production without an
  entitlement. Splitting it into a separate repo can wait for `specs/plan-d-repo-split.md`.
- **The open code owns the seam.** A proprietary feature plugs into a port in the open tree (the
  way AuthPort adapters do in `packages/web-auth`), and the open build runs without it. That is
  what rule 5 means in practice, and a lint rule can enforce it: no import from `proprietary/`
  outside the composition roots.
- **Entitlement is an online check, keyed on the org.** On hosted it is the existing `org-tier`
  gate on `OrganizationRecord.tier`. A self-hosted enterprise deployment checks a signed
  entitlement from `voxpop.audio` for its org DIDs. No licence files, per OCV.
- **Contributions.** `CONTRIBUTING.md` licenses contributions under MIT and asks for a DCO
  sign-off (OCV's recommendation over a CLA), and says that `proprietary/` would be maintained
  in-house.

## 7. What changed in the tree

Landed with the decisions, 2026-12-22:

- `docs/feature-gates.md` gained § Two tracks, and the catalogue holds no `willingness_to_pay`
  entry.
- `organizations.create` is free: the `requireCreatorPro` gate on `POST /organizations`, its
  `FeatureId`, its upsell and its feature doc are gone.
- `apps/public/src/copy/plans.ts`: CSV contact export and widget colours are coming soon on every
  plan, Hobby included; "Advanced analytics" is gone from Creator Pro; hiding Vox Pop branding is
  part of organization branding.
- `docs/features.yaml` gained `crm.contact-export` (planned, free), and `capture.embed-branding`
  records that it is free.
- `CONTRIBUTING.md` asks for a DCO sign-off.

Still open in the tree: SMS reply-back, listed under Creator Pro in `plans.ts`, has no catalogue
entry; and a public page stating rules 1–4 in the buyer's words (`docs/voice.md`) is not written.

## 8. Decisions (2026-12-22)

1. **Two tracks: adopted.** Individual plans charge for cost only; organization plans may also
   charge for proprietary manager features, as `org-tier` gates. Written into
   `docs/feature-gates.md` § Two tracks.
2. **Creating an org is free on hosted.** The code is already MIT, a two-person show with an editor
   is an individual buyer at heart, and the organization plans now have the § 6 features to charge
   for. This also answers `specs/organizations.md` § 10, question 3.
3. **Free denoise: shipped 2026-12-22.** Hobby gets Antiphony's RNNoise and Creator Pro keeps
   ElevenLabs isolation, on prompts and on the replies to them, picked per post by Antiphony's
   processing classes (the processing-classes spec in `bbthorson/antiphony`, contract 0.12.8). The payer's plan picks
   the class (`apps/vox-pop-api/src/lib/denoise-class.ts`); the replier is never the payer.
4. **CSV contact export is free** when built (`crm.contact-export`).
5. **Hiding "powered by Vox Pop" is org white-label only.** Widget colours and logo are free.
6. **"Advanced analytics" is removed from Creator Pro.** Per-creator analytics stay free; network
   reporting is the proprietary candidate in § 6.
7. **The proprietary licence is OCVSAL**, OCV's recommendation, applied when the first § 6
   feature is built. Not before: an empty `proprietary/` directory would be a claim with nothing
   behind it.
8. **No proprietary feature is built ahead of a buyer.** When one asks, the audit log and SSO are
   the cheapest and most asked-for; network reporting is closest to what `specs/positioning.md`
   says a network pays for.
