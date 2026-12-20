---
status: design
last_validated: 2026-07-28
---

# Spec: Contact Creation — naming callers and adding people by hand

> **Status:** **Phase 1 is implemented** (see § 4 for what landed). Phases 2–3
> remain design only — they are the part that needs the safety review below to
> have actually happened.

## 1. The problem

`ensureUserForPhone` (`user-identity-write.ts:113` — the Firebase adapter was deleted in #912; the find-or-create now lives in the Postgres port)
is a find-or-create. Every caller-ID voicemail mints a real Firebase uid and
seeds a stub `users/{uid}` doc with **`handle: ''`** and no `displayName`. Those
stubs become distinct People rows through the write-time projection
(`people-projection.ts`), and the dashboard renders them via
`profile.handle || 'Anonymous'` — [`PeopleListPanel.tsx:133`](../../apps/web/src/components/features/dashboard/panels/PeopleListPanel.tsx),
[`PersonDetailPanel.tsx:233`](../../apps/web/src/components/features/dashboard/panels/PersonDetailPanel.tsx).

**A creator with twenty phone voicemails from twenty different people sees twenty
rows all labelled "Anonymous,"** distinguishable only by phone number. The CRM
cannot label its own contacts. That is the live pain, and it is the reason this
spec exists.

(Distinct from the `guest_sip` sentinel, which is the *withheld*-caller-ID
bucket — one shared row with no `users/` doc, by design. See
`ANONYMOUS_REPLIER_UID` in `packages/shared/types/records.ts`.)

A second, weaker need sits behind it: pre-seeding people who haven't replied yet
("my podcast guests"). That's real but lower value, and it carries essentially
all of the abuse surface — hence the phasing.

## 2. Scope

**In scope**

1. Naming an existing replier (a person already in your People list).
2. Creating a contact by hand for someone who has not replied.
3. Auto-linking (2) to (1) when that person later replies organically.

**Explicitly not in scope**

- Bulk address-book import — that's `mobile-app.md` § 7, and it needs the
  discovery directory this spec deliberately avoids touching.
- Any "is this number a VoxPop user?" lookup. See § 3.
- Any outbound capability attached to a contact. See § 4.
- Org-scoped or shared contacts. Orgs remain deferred.

## 3. Threat model

The reference point is Bluesky's
[contact-import RFC](https://docs.bsky.app/blog/contact-import-rfc). Its threat
model is **not** "spam in lists" — it is **enumeration of the phone-number ↔
identity mapping**: can an attacker learn whether number X belongs to a user, and
whose. The attack is uploading randomised number lists and binary-searching the
match results, parallelised across a bot farm.

Their mitigations, ordered by how much work each does:

1. **Mutual reciprocity** — a match forms only if *both* parties uploaded each
   other. This is the actual defence; an attacker who uploads a million numbers
   matches nobody. Everything else is secondary.
2. **Double opt-in** — never using the feature means never being findable by it.
3. **Pairwise Argon2id + HMAC hashing** — defends the database *at rest*
   (2^33 → 2^65 search space). Breach mitigation, not anti-enumeration.

### 3.1 What transfers, and what doesn't

The RFC's problem arises from matching against a **global** directory. This spec
matches only against the creator's **own inbound activity** — and that
distinction is what makes the feature safe without any of the machinery above.

**The reply is already the disclosure.** A caller-ID voicemail surfaces the
caller's phone number to the creator today: `EnrichedReplier.phoneNumber` is
lifted straight onto the People row for exactly this purpose
(`people.ts`, `EnrichedReplierSchema` in `packages/shared/types/views.ts`).
So joining a hand-made card against rows the creator already receives reveals
nothing the creator didn't already hold. It is a local join over first-party data.

| Match against | Leaks? | Requirement |
| :--- | :--- | :--- |
| The creator's own projection (`people/{me}/items/*`) | No — those numbers are already disclosed to them | None |
| A global discovery directory | **Yes — this is the oracle** | Reciprocity (`mobile-app.md` § 7) |

**Invariant A — no directory reads.** A manually-created contact never queries
the discovery directory and never resolves against the global user base. Contact
creation returns the same response, with the same latency, whether or not the
identifier corresponds to a VoxPop account. No "we found them!" state exists.

Rate limiting is not an alternative here. The RFC went to reciprocity precisely
because rate limits are a speed bump to a bot farm. If a resolve capability is
ever wanted, it is a *separate* feature requiring the § 3.3 conditions — not a
field on this form.

### 3.2 Why reachability needs no new consent machinery

There was previously an outbound SMS sender (`sendCallerInviteSms`, formerly in
`apps/telephony/src/lib/sms.ts` and retired from the SIP flow in PR #1175;
[`ivr-service.ts`](../../apps/telephony/src/lib/ivr-service.ts) now only creates
the reply). Its consent basis was that *the recipient dialled your number and left a
voicemail*. Manual contact creation would still be the first path putting a person into
the system **without any inbound act on their part**. If an invite/notify/
distribute capability ever attached to contacts, "type numbers into a form → we
text them" is a robocall platform, with US TCPA exposure at $500–$1,500 per
message and no statutory cap.

The design avoids needing a consent state machine at all:

**Invariant B — reachability is a property of the projection row, not the contact
card.** A merge does not grant reachability; it only causes two things to be
displayed together. Outbound paths keep asking the question they already
implicitly ask — *is there a reply-origin row for this person?* — and the answer
is unchanged by any merge, because reachability was always coming from the
replier side.

The join key **is** the consent record. There is no `origin` flag to enforce at
every call site and no way to forget one.

**Invariant C — no notification, ever.** Contact creation and merging produce no
side effect observable by the target. Bluesky's `sendNotification` ("someone you
know joined") is the most contested piece of that namespace for this reason.

**Invariant D — viewer-scoped, non-propagating.** A creator asserting "this number
is @alice" must never become a fact any other account can read. This already
holds — `people.ts` documents that merge "does not propagate to the canonical
tier" — and must be preserved absolutely, or it becomes an identity-spoofing
primitive.

### 3.3 If a resolve capability is ever added

Out of scope here, recorded so the bar is written down. It would require, at
minimum: opt-in enrolment separate from phone verification (`mobile-app.md` § 7
correctly calls out that silently enrolling call-forwarding verifiers is "the
exact move that burned Bluesky/Facebook"), **plus mutual reciprocity**. Deferred
matching alone does not fix the oracle — if a card silently links to @alice six
months later, the creator has still learned alice's number; the delay only adds
latency to the leak.

## 4. Phases

### Phase 1 — Inline naming ✅ shipped

A display-name field on the existing person detail panel, beside notes and tags.

- **Value:** resolves the twenty-"Anonymous"-rows problem outright.
- **Enumeration surface:** zero. The number arrived inbound; nothing is probed.
- **New routes:** none.
- **New consent questions:** none — the person is already a replier.

Arguably a bug fix rather than a feature: the CRM currently cannot label its own
contacts. Independently shippable, and it is the bulk of the user-visible value
in this whole spec.

Storage: a `displayName` field on `PersonEnrichmentRecord` (§ 5). It is a
**per-viewer label**, not a profile edit — it must not write to `users/{uid}`,
which belongs to the target, not the viewer.

Read path: the People composition prefers the viewer's label over the canonical
profile — `enrichment.displayName || profile.displayName || profile.handle ||
'Anonymous'`.

**What landed:**

| Layer | Change |
| :--- | :--- |
| `packages/shared/types/records.ts` | `PersonEnrichmentRecord.displayName` (per § 5; `manual` deferred to Phase 2). |
| `packages/shared/api-codecs.ts` | `PersonNotesUpdateSchema.displayName`, max 120. |
| `packages/shared/types/views.ts` | `EnrichedReplier.viewerDisplayName` — lifted **beside** `profile`, never merged into it, so one viewer's private label can't read as a fact about the target's account. |
| `packages/hosted/services/person-enrichments.ts` | `getNotes` returns the label; new `getDisplayNames(viewerUid)` → `targetUid → label` in one prefix query. |
| `apps/vox-pop-api/.../people.ts` | `GET /people` joins labels in (parallel with the profile batch); `POST /{targetUid}/notes` accepts `displayName` and moved to the `burst` preset per § 8. |
| `apps/web/src/lib/person-label.ts` | `personLabel()` / `personLabelOrEmpty()` — the single precedence chain, used by the list row, the detail header, avatar initials, sort and search. |
| `apps/web/.../DisplayNameField.tsx` | Save on blur/Enter (not debounced — a name is short and deliberate), with NotesField's unmount flush so switching contacts mid-edit doesn't drop it. |
| `firestore.rules` | Explicit deny on `people/{ownerUid}/items` (§ 7 — it had no rule at all, relying on implicit default-deny). |

Not done in this phase, and deliberately: the label is the only thing lifted
into the list composition, so `notes`/`tags` still cost a per-person fetch when
a contact is opened. That's unchanged behaviour, not new debt.

### Phase 2 — Manual contacts (`/relationships/new`)

A route for creating a card for someone who has not replied.

**Route placement.** `apps/web/src/app/(focus)/relationships/new/page.tsx` — the
`(focus)` group, matching `(focus)/prompts/new/page.tsx`: full-screen, chromeless,
explicit exit. Note `/relationships` itself is a redirect alias to
`/?tab=relationships` (`(dashboard)/relationships/page.tsx`), exactly as
`/prompts` is; a redirect parent and a real `/new` child already coexist.

**Form fields:** name (required), phone (optional, E.164-validated), handle
(optional), notes, tags.

**Phone is optional, and the UI must be honest about what omitting it means.**
The phone number is the *join key*, and in a telephony-inbound product it is the
only join key that exists — an anonymous voicemail arrives with a number and
nothing else. A card with no phone can never auto-link to anything; it is a
sticky note. That is a legitimate thing to ship, but the UI must not imply the
card will ever become a person.

Per Invariant A, submitting the form yields no signal about whether the number or
handle is a known account.

### Phase 3 — Auto-merge on organic reply

When a reply arrives, link it to a waiting card.

```
inbound reply (uid U, phone P) recorded for owner O
   │
   ├─ recordPersonReply({ ownerUid: O, personUid: U })   ← unchanged
   │
   └─ scan O's enrichments for a card whose aliases contain `tel:P`
        ├─ none  → done
        └─ found → append `uid:U` to that card's aliases
```

The scan uses the existing prefix query, `listViewerEnrichments`
(`person-enrichments-dependencies.ts`), which already range-scans
`documentId()` over the half-open prefix range `["{viewer}_", "{viewer}_" + HIGH_SENTINEL)`.

This runs on the write path, off the response path, and **best-effort** —
matching the posture of `recordAudienceReplyBestEffort` in `reply-creation.ts`.
A failed link must never fail a reply.

Per Invariant B this grants no new capability: `U` was reachable the moment it
had a projection row, and the card was never reachable at all.

## 5. Data model

Extend `PersonEnrichmentRecordSchema` (`packages/shared/types/records.ts`):

```ts
/** Per-viewer display label for the target. NOT a profile edit — the viewer
 *  names their own contact; `users/{uid}` belongs to the target. */
displayName: z.string().max(120).optional(),

/** True when this entry was created by hand rather than derived from a reply.
 *  Presentational only — reachability is decided by the projection row
 *  (Invariant B), never by this flag. */
manual: z.boolean().optional(),
```

`aliases` needs no change. The vocabulary already documents `tel:` and `mailto:`
alongside `uid:` / `did:` / `handle:`, and `UID_ALIAS_PREFIX` / `uidAlias()` in
`packages/hosted/services/person-enrichments.ts` give the encoding.

### 5.1 Synthetic ids for cards with no uid

`personEnrichmentId(viewerUid, targetUid)` requires a target uid; a hand-made
card has none. Manual contacts use a synthetic target:

```
enrichments/people/items/{viewerUid}_local:{uuid}
```

`targetUidFromId()` already recovers this correctly — it strips the known
`{viewerUid}_` prefix rather than splitting on `_`, so a target containing a
colon (or an underscore, as `guest_sip` does) round-trips intact.

### 5.2 Read-path composition

`GET /api/v1/people` currently returns projection rows joined to profiles. It
gains a second source and a collapse:

1. Projection rows (as today) → reachable people who have replied.
2. Manual cards with no `uid:` alias → non-reachable, zero counts, no activity.
3. Any card whose `aliases` contains `uid:<row.personUid>` collapses into that
   row, contributing `displayName`, `notes`, `tags`.

**This is the collapse `GET /people/merge-map` already specifies and no client
implements.** The audit of the folded-in relationships code found merge to be
write-only: `POST /people/{uid}/merge` and `GET /people/merge-map` ship, are
tested, and have zero client callers, so a merge today stores an alias and
changes nothing on screen. This spec is what makes those endpoints load-bearing —
they should not be deleted.

Doing the collapse **server-side** in the composition is preferable to the
client-side collapse the current route doc describes: one place, testable, and
the client stops needing a second round trip.

## 6. API surface

| Method | Path | Notes |
| :--- | :--- | :--- |
| `POST` | `/api/v1/people` | Create a manual contact. Returns the new `local:` id. Rate limit: `standard`, not `write` (§ 8). |
| `POST` | `/api/v1/people/{targetUid}/notes` | Extended to accept `displayName`. Merge-write semantics unchanged. |
| `DELETE` | `/api/v1/people/{targetUid}/merge` | **New — un-merge.** Removes one `uid:` alias. |
| `GET` | `/api/v1/people` | Unchanged shape; composition extended per § 5.2. |

`POST /api/v1/people` is a genuinely new verb on a path that is currently
read-only. It must return an identical response whether or not the supplied
phone/handle matches a known account (Invariant A).

**Un-merge is required, not optional.** `appendAlias` is `arrayUnion`-only, so a
link is currently permanent via the API. Auto-merge on a **recycled phone
number** will eventually mis-link someone — the Bluesky RFC flags number
recycling explicitly — and a mis-link binds a stranger's voicemails to a named
card. Phase 3 must not ship without the undo.

## 7. Storage of `tel:` — decision required

`mobile-app.md` § 7 argues the host's own contacts need no hashing: the host
already owns their address-book plaintext, and hashing protects *everyone else's*
verified numbers. That reasoning is sound and covers this feature.

The consequence is that `enrichments/people/items` becomes, at rest, a
cross-creator phone-number database. The join only ever needs **equality**, so
`HMAC(e164, server pepper)` would work and no plaintext need be stored — at the
cost of not being able to display the number back to a creator who typed it in.
Storing both buys nothing.

**Recommendation:** plaintext `tel:`, plus (a) an explicit
`allow read, write: if false` rule for the collection and (b) treating it as a
breach-tier asset in ops. The audit found `enrichments/people/items` *does* carry
an explicit deny but the sibling `people/{ownerUid}/items` projection had **no
rule at all** — safe only via Firestore's implicit default deny.

*(a) is done:* Phase 1 added the explicit `people/{ownerUid}/items` deny and
noted the breach-tier status on both blocks. The plaintext-vs-HMAC question
itself is still open — nothing stores a `tel:` alias yet.

Recorded as a decision, not a default. See § 9.

## 8. Rate limiting

Do **not** put these behind `RATE_LIMITS.write`. That preset is 10 per 15 minutes
and **keyed by IP**, not uid (`rate-limit.ts:247` — `customKey || ip`, and no
route passes a custom key). It is already shared by notes autosave, tag edits and
`POST /replies/{id}/read`, which fires once per reply viewed; the audit found
that bucket is exhaustible by ordinary inbox reading.

- Contact creation → `standard` (10/min).
- `displayName` / notes / tags writes → `burst` (20/min), documented at
  `rate-limit.ts:51` as "Frequent writes: session management, autosave" — which
  is exactly what the 1s-debounced `NotesField` does.

## 9. Open decisions

1. **`tel:` at rest — plaintext or HMAC?** (§ 7.) Recommendation: plaintext plus
   explicit deny rules. Needs an explicit call.
2. **Does the People list cap become a real problem?** `listPeople` silently
   truncates at 200 with no cursor and the client has no pagination. Manual
   creation makes that reachable by ordinary use rather than by success, which
   promotes the audit's finding from theoretical to a blocker for Phase 2.
3. **Should a manual card be deletable, or only archivable?** Deletion is
   simplest; the mobile spec's "Attic" concept (`mobile-app.md` § 5) suggests
   archive-not-delete is the eventual house style.
4. **Handle-based cards.** A card with a `handle:` alias but no phone is
   creatable but never auto-links, since replies resolve by uid/phone, not
   handle. Either wire handle→uid resolution at reply time (which needs the § 3.3
   bar if it touches the global user base) or leave handle as a label-only field.
   Recommendation: label-only for now.

## 10. Test coverage this must add

The audit found the relevant Firestore bindings untested — `people-projection.ts`,
`person-enrichments-dependencies.ts`, and
`packages/hosted/services/person-enrichments.ts` have no test files, while sibling
hosted services (`screening`, `reply-app-enrichment`, `connector-config`) all do.
The route tests mock all three wholesale, so nothing exercises the real semantics.
This feature must not land on top of that gap. At minimum:

- ✅ `person-enrichments.ts` — covered by `person-enrichments.test.ts` (Phase 1):
  viewer scoping, merge-write, empty defaults, `getDisplayNames`, `getMergeMap`,
  self-merge rejection, alias dedup, and `targetUidFromId` against `guest_sip`
  and `local:` ids. Un-merge is still to add with Phase 3.
- `person-enrichments-dependencies.ts` — the `tel:` alias scan, and the
  `documentId()` prefix range against a `local:` target.
- The § 5.2 composition — a manual card collapsing into a projection row, and the
  label precedence chain.
- **An Invariant A regression test:** creating a contact for a phone number that
  *is* a known user and one that is not must produce byte-identical responses.

## 11. Relationship to other specs

- [`replier-atproto-identity.md`](replier-atproto-identity.md) adds repliers'
  own atproto identities and follow graphs to People, under this spec's
  invariants.
- **`mobile-app.md` § 7** — bulk contact sync and the opt-in `HMAC(e164) → uid`
  discovery directory. This spec deliberately does **not** touch that directory;
  the two meet only if § 3.3 is ever taken up.
- **`data-separation.md` § 3** — enrichments are tier-2; nothing here writes to
  the canonical tier.
- **`archive/people-enrichment-split.md`** — origin of the `(viewer, target)`
  composite-key design and the alias vocabulary.
- **`archive/people-lexicon-prior-art.md`** — why `app.bsky.contact.*` is a
  find-friends pipeline rather than a contact directory, and why none of it is
  drop-in reusable here.
