---
status: active
last_validated: 2026-12-17
---

# Spec: Positioning — three levels, four buyers

The internal model for who Vox Pop is for and why one product serves all of
them. **This is not the site information architecture** — see § 6 before using
any of this vocabulary in public copy.

Pairs with [`docs/voice.md`](../docs/voice.md) (how the copy sounds) and
[`design-system-public.md`](./design-system-public.md) (how the pages look).
This doc answers the question those two assume: what is being said, and to whom.

---

## 1. The medium is the argument

Everything below sits on one claim, and it is the only part that belongs in
public copy more or less verbatim:

> **Voice carries more than text and asks less than video. The tooling for it
> stopped at voicemail.**

Three checkable statements, none about the product. A voice carries inflection,
pace, the pause before an answer. Video asks a person to think about how they
look before they say anything. And the one place voice already lives at scale is
voicemail — 8 kHz audio behind a keypad, with a capture path nobody enjoys.

The product is: **multiple surfaces for capturing voice, cleanup on the way in,
and metadata around what was said.** Every buyer below is paying for some
portion of that sentence.

---

## 2. Three levels

The levels are borrowed from AT Protocol's own structure — users, spaces,
PDSes. That is not decoration: it is why one product legitimately serves four
buyers instead of being four products sharing a logo.

| Level | The unit | Who buys it | What they are buying |
| --- | --- | --- | --- |
| **User** | one person's identity and data | the individual | their own line, and the people on the other end of it |
| **Space** | a permissioned group and its records | a producer · a network | the people inside their space, and what those people said |
| **PDS** | the host of identity and data | an MVNO · any identity operator | becoming the root the other two levels depend on |

### Why "space" is the right word and still needs care

`atproto spaces` is real: an alpha on 2026-08-21, public beta from 2026-12-01 (Proposal 0016;
the research trail is in [`archive/organizations-2026-09.md`](./archive/organizations-2026-09.md)
§ 11). So the vocabulary is grounded rather than invented.

**Adopted 2026-10-11** ([`organizations.md`](./organizations.md) § 5): each prompt's
replies live in an atproto space, and an org has its own DID. An org is still not
itself a space; the space is the conversation under a prompt.

**Partly literal since 2026-10-11, orgs Phases 1–5 + Phase 6 M1 shipped 2026-12-15.**
Reply spaces for personal prompts are built ([`organizations.md`](./organizations.md) § 5):
each new prompt gets a reply space on Antiphony, its replies are stored there, and their
playback URLs are signed and expire. Orgs now scope prompts, member reply access, shared
audience/notes/tags, public org profiles, and Atmosphere Group OAuth (`org.atgrp`). Putting an
org's prompts and reply spaces on its own group host (Phase 6 M2) is built but switched off
(2026-12-24): no org can link a group until it has run against a real host. At the *buyer*
level "space" is therefore still partly a borrow until that is turned on.

The rule for public copy holds either way: never imply that the product runs on
atproto spaces beyond what is built. "Replies are private to you" is true and
fine; "your team's space on AT Protocol" is not, yet. Getting that wrong would
violate `voice.md` § 5 at the level of the framing itself, which is harder to
spot than a bad sentence — and now that part of the borrow is real, it is easier
than ever to start speaking as if all of it were.

---

## 3. The gradient inside the space level

The producer and the network are not two levels. They are two positions on one
axis inside the space level:

```
  CAPTURE ─────────────────────────────────────────────► ENRICHMENT
  "get the audio"                          "know who the audience is"

  Producer                                              Network
  one space                                             many spaces
  needs the recording                                   needs the record
```

A producer mostly needs the audio to exist and be usable. A network mostly needs
the listener data to resolve into an audience it can describe and sell against.
Both use the same capture surfaces and the same enrichment pipeline; they weight
the two halves differently.

This is why the two pages can share proof artifacts and differ only in the
denominator — segments and patrons for one, eCPM and sell-through for the other.

---

## 4. The two domains, and why the carrier is not a fifth product

Cut the same three levels across the two domains and the four buyers fall out,
with the upper altitude in each column being a **hosting or aggregation posture
rather than a different product**:

| | Podcasting | Telephony |
| --- | --- | --- |
| **Operates on it** | Producer — capture | Individual — routing and relationships |
| **Runs it** | Network — enrichment across spaces | MVNO — hosts the whole thing |

The consequence worth acting on: **the consumer product and the MVNO product are
the same product sold twice** — retail to a person, wholesale to a carrier who
hosts it for their subscribers. An MVNO subscriber wants what an individual
wants: calls triaged, messages transcribed, contacts that maintain themselves.
The MVNO wants to be the one operating it.

Build once, sell at two altitudes. That is much cheaper to keep true than four
independent product stories.

### There is no shared thesis for network and MVNO

Worth recording because it was chased and it does not exist. A podcast network
and a carrier look like peers — both "run a network" — but they sit at different
levels: a network is at the space level, a carrier at the PDS level. Any
framing that pairs them is forcing a symmetry the structure does not have.

---

## 5. The pricing ladder

The packaging follows the levels, which is why it is explicable and why it
should not drift. All four rungs already exist in
[`apps/public/src/copy/plans.ts`](../apps/public/src/copy/plans.ts).

**Nothing above the free rung is purchasable, and no prices are set.** The
`$49` that Business & Networks used to show was removed for that reason.

| Level | Plan (`id`) | Shown as | Today |
| --- | --- | --- | --- |
| User — hobby | Hobby (`free`) · $0 | a price | **Live.** Unlimited prompts and replies, widget, SMS verification, transcription, basic CRM, playback and raw download, public profile. |
| User — working operation | Creator Pro (`creator_pro`) | Coming Soon | Not purchasable. SMS reply-back, noise removal, AI scoring (sentiment, energy, engagement): each a cost pass-through ([`open-core-placement.md`](./open-core-placement.md)). CSV export and widget colours are free on every plan when built. |
| Space — managed | Business & Networks (`business`) | Coming Soon | Not purchasable. Org prompts, member reply access, shared audience/notes/tags, public org profiles, and Atmosphere Group OAuth (Phases 1–5 + Phase 6 M1) are built; group-host org reply spaces (Phase 6 M2) are built but switched off. |
| PDS — hosted | Enterprise & Telecoms (`enterprise`) | Coming Soon | Not purchasable. Tagline already reads "dedicated tenant infrastructure for carriers & enterprise self-hosters". |

### A phone number is priced on its own, except where it is the point

A dial-in number carries a real recurring cost, so on the **free tier it is
bought separately, per number** rather than folded into a flat rung.

**Creator Pro includes one.** That tier is built around the hotline, and making
someone buy the headline feature on top of the plan they bought for it would be
its own kind of dishonesty. Additional numbers are separate on every tier.

Stated in the feature description, the FAQ and the help centre; no rate, because
nothing is purchasable.

### The open-core rung

`enterprise` is *Vox Pop hosting the PDS*. The rung below it is **the operator
hosting it themselves**, which is free, because Antiphony is open source. That
is not a plan and should never be priced — it is the credibility that makes the
carrier conversation possible at all, since it proves the Enterprise tier is
bought for operations rather than for access.

State it plainly in carrier collateral: self-host for nothing, or pay to have it
run. Both are supported.

### Where transcription sits

Enrichment is the paid rung, but **transcription stays free**. It is how a
hundred replies get skimmed instead of played, and gating it would make the free
tier unusable rather than merely limited. The paid line sits above it:
sentiment, energy and engagement scoring, analytics.

Summaries and quote extraction are no longer produced: scoring moved to
Cloudflare's Clef model on 2026-10-07, which cannot write text (see
[`docs/features/enrichment-ai-metadata.md`](../docs/features/enrichment-ai-metadata.md)).
`plans.ts` still advertises *AI response summaries & quotes* on Creator Pro,
which is harmless while the tier is Coming Soon but must be corrected before it
ships.

`plans.ts` already splits exactly here — `basicTranscriptions` free,
`aiSummaries` in Creator Pro. Keep that line where it is.

**Nothing above transcription runs on a free reply.** The scores are not
computed and quietly withheld; they are not computed.
That matters for cost and it matters for the claim: the free tier is the whole
product minus enrichment, not a crippled version of an enriched one.

---

## 6. This is not the site IA

The nav will never read *Users / Spaces / PDSes*. Nobody buys a PDS; a podcaster
does not know the word and a carrier executive does not care. Naming pages after
protocol architecture is the "name it how the system is built rather than how
people recognise it" failure, and it would undo the work in `voice.md` § 3.

Use this model to decide **what a page argues**. Use the buyer's own vocabulary
to **write** it:

The three levels map one-to-one onto the three pages that already exist. No
new routes were needed — the "four audiences" never had four pages, because the
individual and the producer are one buyer at two levels of seriousness.

| Level | Page | Nav label | Ladder |
| --- | --- | --- | --- |
| User | `/` | For podcasters | Hobby → Creator Pro |
| Space | `/growth` | For networks | Business & Networks |
| PDS | `/mvno` | *(unlinked — BD only)* | Enterprise & Telecoms |

`Hobby` is a display name only. The plan `id` stays `free`, because it is a tier
identifier read by the BFF's `require-tier` middleware, `apps/telephony` and
`docs/features.yaml` — renaming the display name is copy, renaming the tier is
gating. `Creator Pro` keeps its name for the same reason.

`creators` is not used as a label for people anywhere in the nav or copy
(`voice.md` § 3).

---

## 7. Retention: the record outlives the audio

Decided 2026-08-23, direction rather than design — nothing here is built.

- **Metadata goes to the user's PDS.** The record of a post — who, when, the
  transcript, the disposition — belongs in the repo the person controls, which
  is the strongest form the ownership claim can take.
- **Audio blobs expire when nobody is paying to store them.** Blobs are the
  cost; the record is not. A free account keeps the searchable history while
  the audio ages out.
- **Export before expiry.** If it is cheap enough, offer to send someone their
  posts rather than simply dropping them.

Why the split matters beyond cost: **expiring a creator's audio destroys other
people's voices.** A listener's forty seconds cannot be re-recorded, which makes
this unlike an ordinary storage cap where the user still holds the file. Keeping
the record and offering the export is what lets "no lock-in" stay true through
an expiry.

### The shape of the free tier's limits

Direction as of 2026-08-23, still unbuilt:

- **A live prompt stays live.** Nothing expires while it is accepting replies.
- **Archiving starts the clock.** Roughly **30 days** of retention on an
  archived prompt's audio, after which the blobs go and the record stays.
- **A cap on how many prompts can be live at once** on the free tier — see the
  conflict below before building it.

Retention is the half with a cost story: storage is a real recurring bill, it
scales with what is kept, and a tier boundary drawn on it is legible to the
person paying. It is also the gentler of the two limits, because archiving is a
deliberate act — nobody loses anything they are still using.

### ⚠️ A live-prompt cap reverses a decision from 2026-08-09

`prompts.live-limit` is `superseded` in
[`docs/features.yaml`](../docs/features.yaml), and the note is explicit:

> Never built, and should not be. A second live prompt costs nothing to serve,
> so this was a willingness-to-pay lever with no cost story. Replaced by the
> phone-ingress gate, which has a real recurring bill behind it.

[`mobile-app.md`](./future/mobile-app.md) records the same call at more length:
it was **the second `willingness_to_pay` gate to be proposed and dropped** (the
other was advanced analytics, 2026-08-13), and *"the catalog now holds none.
Every paid entry has a real invoice behind it."*

So a prompt cap is not a small addition — it reopens a policy the catalog was
deliberately cleared of, and `docs/feature-gates.md` is what enforces that.
Three honest ways forward:

1. **Let retention carry the weight alone.** It has the cost story; the cap does
   not. This keeps the policy intact and is the smallest change.
2. **Reverse the policy on purpose**, with `features.yaml` and
   `feature-gates.md` updated to say willingness-to-pay gates are allowed again
   and why. A cap is defensible as *segmentation* — one live prompt is a
   hobbyist, ten is an operation — but that is willingness-to-pay by another
   name, and the doc should say so rather than dress it as cost.
3. **Find the cost story.** If many live prompts drive reply volume, the honest
   gate is on replies or storage, not on the prompt count that proxies them.

**Nothing in the copy asserts any of this yet, and none should** until the
thresholds and the export exist. `period: 'forever'` was removed from the free
plan for exactly this reason: it promised the opposite of a policy that had not
been decided.

`Unlimited web prompts & replies` stays on the free plan for now because **it is
true today** — the cap is not built and may not be. Saying "unlimited" is not
the same trap as saying "forever": one describes the product as it is, the other
promised the future. If a cap ships, that line changes with it.

---

## 8. Open questions

1. **Does a live-prompt cap happen at all?** § 7 lays out three ways forward.
   It reverses `prompts.live-limit`, which was killed on purpose on 2026-08-09
   for having no cost story, so it needs a deliberate answer rather than a
   quiet reintroduction.

2. **Retention details.** 30 days on archived prompts is the shape. What warning
   precedes expiry, and whether the export is self-serve or a request, are open.

3. **`business` packaging is still unsettled.** Org prompts, member reply
   access, shared audience/notes/tags, and Atmosphere Group OAuth (Phases 1–5 +
   Phase 6 M1) are built, and org-hosted reply spaces (Phase 6 M2) are built but
   switched off until a group host is deployed and tested — the final shape of this tier may change before
   it is sold.

4. **The consumer routing product still has no rung of its own.** § 4 says it is
   the same product sold retail, and the free tier covers it — a person routing
   their calls pays nothing and gets no enrichment, exactly like a hobby
   podcaster. What is unresolved is whether it stays that way once the device
   side ships, since its value units are routed calls and contacts rather than
   prompts and replies.

### Resolved

- ~~Retention contradicts what is published~~ — `forever` removed; § 7 records
  the direction.
- ~~The individual consumer has no plan~~ — they are on the free tier and are
  not enriched; a number is the only thing they buy.
- ~~Is `space` the wrong word~~ — grounded, and literal at the prompt level
  since reply spaces shipped (§ 2); still a borrow at the org level.
