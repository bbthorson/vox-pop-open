# People Lexicon — AT Protocol Prior Art

> **Status:** Research notes — no code. Captured 2026-05-25 as context-
> gathering for the eventual `apps/relationships/` lexicon work. Companion
> to [`specs/people-enrichment-split.md`](./people-enrichment-split.md),
> which covers the Firestore-side storage model; this doc covers the
> *lexicon* side — what AT Protocol primitives exist, what they cover,
> and what we'd need to define ourselves.
>
> **Not a green-light to implement.** People-enrichment is deferred
> until `apps/relationships/` is on the near-term roadmap; this is just the
> prior-art survey so we don't re-research from scratch when it is.

## 1. Why look at AT Protocol primitives first

Vox Pop's `apps/relationships/` will eventually need to model two things:

1. **A contact directory** — every person who has left the creator a
   voice reply, with the creator's notes / tags / status on each.
2. **An identity-merge flow** — "this anonymous phone-only contact and
   this @-handle contact are the same person."

Both are inherently relational data about *other actors*. Since Vox Pop
is already publishing lexicons (see [`lexicons/README.md`](../lexicons/README.md))
and is positioning around AT Protocol semantics (per the
`user_atproto_framing.md` memory), the right first move is to check
whether bsky or the community has already defined the shapes we'd need.

Findings: **no existing primitive covers the contact-directory shape.**
The closest things are useful as templates, not drop-in reuse.

## 2. What `app.bsky.contact.*` actually is

Reading the namespace name, you'd expect a contact directory. It isn't.
It's a **contact-import / find-friends pipeline** — the classic
social-onboarding flow where you upload your phone contacts and the
app tells you which of them are already on the network.

Confirmed by reading the JSON in
[`bluesky-social/atproto/lexicons/app/bsky/contact/`](https://github.com/bluesky-social/atproto/tree/main/lexicons/app/bsky/contact):

| File | Type | What it does |
| :--- | :--- | :--- |
| `defs.json` | object types only | `matchAndContactIndex`, `syncStatus`, `notification` — utility objects, **no `record` types** |
| `startPhoneVerification` / `verifyPhone` | procedure | Gate the import behind SMS verification (anti-harvest) |
| `importContacts` | procedure | Upload the phone-book payload |
| `getSyncStatus` | query | Check progress / last-sync timestamp |
| `getMatches` | query | Return matched bsky profiles (`app.bsky.actor.defs#profileView`) |
| `dismissMatch` | procedure | Hide a match from future results |
| `removeData` | procedure | Purge the uploaded phone-book payload |
| `sendNotification` | procedure | "Someone you know joined" outbound notification |

Critical observation: **nothing in this namespace is a `record` type.**
Imported contacts live in server-side `bsync` storage, not in the
user's PDS. That's why `removeData` exists as a first-class endpoint —
the data isn't repo-native, so a normal `deleteRecord` doesn't reach it.

So the mental model gap is:

- **bsky's `app.bsky.contact`**: "intersect my phone contacts with the
  bsky user base → suggest follows."
- **vox-pop's `apps/relationships`**: "list everyone who's left me a voice
  reply, plus my private notes / tags / status on each."

Different problem. But some sub-shapes are directly applicable — see § 5.

## 3. What the existing graph primitives give us

The closer-fit AT Protocol primitives are in `app.bsky.graph.*`:

### `app.bsky.graph.list`

Source: [list.json](https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/graph/list.json)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `name` | string | 1–64 chars, the list's display name |
| `purpose` | ref → `defs#listPurpose` | Enum (modlist / curatelist / referencelist) |
| `description` | string | ≤300 graphemes, free-form |
| `avatar` | blob | PNG/JPEG ≤1MB |
| `createdAt` | datetime | required |

A `list` is **a record in the curator's repo** that names a curated
group of actors. It owns the *group* metadata. The bsky-defined
purposes (moderation / curation / reference) don't map well to "a
podcaster's listener list," but the *shape* and *ownership pattern*
(record lives in the curator's repo, references subjects by DID) do.

### `app.bsky.graph.listitem`

Source: [listitem.json](https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/graph/listitem.json)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `subject` | did | The actor being listed |
| `list` | at-uri | Strong-ref back to the parent `list` record |
| `createdAt` | datetime | required |

This is the right ownership pattern (creator's repo, points at subject
DID) but the **payload is empty**. There's nowhere to put notes, tags,
or status. Vox Pop's contact directory needs everything `listitem`
doesn't carry.

## 4. What `app.bsky.actor.profile` tells us about a *self*-profile

Source: [profile.json](https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/actor/profile.json)

| Field | Type | Notes |
| :--- | :--- | :--- |
| `displayName` | string | ≤64 graphemes |
| `description` | string | ≤256 graphemes — the "bio" |
| `pronouns` | string | ≤20 graphemes |
| `website` | uri | required URI format if present |
| `avatar` | blob | PNG/JPEG ≤1MB |
| `banner` | blob | PNG/JPEG ≤1MB |
| `pinnedPost` | strongRef | optional |
| `labels` | union → `selfLabels` | optional |
| `createdAt` | datetime | optional |

This models **what you publish about yourself**, owned by yourself, at
the literal `self` rkey (one record per actor). Vox Pop already has the
parallel `com.voxpop.actor.profile` — see [`lexicons/README.md` § 3](../lexicons/README.md).

The shapes are *complementary*, not overlapping:

| Field type | bsky has | vox-pop has |
| :--- | :--- | :--- |
| Display (rendered on a profile page) | displayName, description, avatar, banner, pronouns, website | (none) |
| Operational (drives app behavior) | (none) | handle, usageIntent, rssFeed |

This is useful input to the eventual settings-page design — see § 7.

## 5. Pieces of `app.bsky.contact.*` we *can* reuse

Even though the namespace doesn't model what we need overall, three
sub-shapes are directly applicable to `apps/relationships/`:

### 5a. Phone-verification gate

`startPhoneVerification` → SMS code → `verifyPhone`. Same shape as
what Vox Pop already does for reply phone-gating. When `apps/relationships/`
exposes any "look up a contact by phone" surface, naming-align its
verification endpoints to this pattern so atproto-aware clients can
reuse their existing flow.

### 5b. `matchAndContactIndex` for anonymous → identified merge

`app.bsky.contact.defs#matchAndContactIndex` pairs an imported
contact-book entry (positional index in the upload payload) to a
resolved bsky profile. The semantic — *"this external identifier and
this atproto identity are the same person"* — is exactly the shape
`apps/relationships/`'s identity-merge feature needs (see
`people-enrichment-split.md` § 5). The bsky version is single-direction
(uploaded phone → bsky DID); ours would be bidirectional (any of
phone, email, or atproto DID can be the "alias" or the "primary"), but
the object shape is a good starting template.

### 5c. `removeData` as a first-class hygiene primitive

bsky models contact-purge as its own endpoint, not as a flag in a
settings page. **Copy this.** When `apps/relationships/` stores any PII
that doesn't sit on a normal repo record (phone-to-uid mappings, merge
graph, etc.), give it a dedicated `removeData` endpoint and surface it
in the privacy UI. Easier to audit, easier to test, easier to wire to
deletion-of-account flows.

## 6. The two-lexicon model for `apps/relationships/`

Synthesizing § 3 and § 5: `apps/relationships/` would expose **two
lexicons**, not one. (And per § 11, the record lexicon should round-trip
**vCard 4.0** — the sketch's `externalIds` + `mergedAliases` have since
been unified into a single vCard/URI-aligned `aliases` set in the live
schema.)

### `com.voxpop.people.contact` (record type)

Mirrors `app.bsky.graph.listitem`'s ownership pattern (record lives in
the *creator's* repo, references subject by DID) but carries the
payload `listitem` lacks.

```jsonc
// rough shape — not yet authored
{
  "lexicon": 1,
  "id": "com.voxpop.people.contact",
  "defs": {
    "main": {
      "type": "record",
      "key": "tid",
      "record": {
        "type": "object",
        "required": ["createdAt"],
        "properties": {
          "subject":        { "type": "string", "format": "did" },        // optional — anonymous (phone-only) contacts exist
          "externalIds":    { "type": "array", "items": { "type": "string" } }, // phone:+1..., email:..., for pre-identity contacts
          "displayName":    { "type": "string", "maxGraphemes": 64 },     // creator-set, may diverge from subject's own profile
          "notes":          { "type": "string", "maxGraphemes": 4000 },   // private to creator
          "tags":           { "type": "array", "items": { "type": "string" } },
          "status":         { "type": "string", "knownValues": ["active", "archived", "blocked"] },
          "firstHeardFrom": { "type": "string", "format": "datetime" },
          "lastHeardFrom":  { "type": "string", "format": "datetime" },
          "mergedAliases":  { "type": "array", "items": { "type": "string" } }, // other personIds (per people-enrichment-split § 5)
          "createdAt":      { "type": "string", "format": "datetime" }
        }
      }
    }
  }
}
```

Key choices:

- **`subject` is optional.** Vox Pop has phone-only listeners who may
  never adopt an atproto identity. `app.bsky.graph.listitem` makes
  subject required (DID); we can't.
- **`externalIds` carries phone/email** for pre-identity contacts. When
  the contact later resolves to a DID, `subject` is populated and
  `externalIds` may be kept for history.
- **`notes` is in the record — *conditional* on never publishing the
  record to a public PDS.** AT Protocol repos are public by default —
  they're designed to be sync'd by relays and rebroadcast to AppViews.
  So a `com.voxpop.people.contact` record with `notes` / `externalIds` /
  `mergedAliases` published to a standard PDS would leak PII. The
  "fields live on the record" choice is only viable if we keep these
  records in private Firestore storage rather than publishing them.
  § 9.5 is the explicit decision point — and almost certainly the
  answer is "do not publish." Compare to the `ReplyRecord.notes`
  field that prompted the reply-notes split: that field was on a
  record that did flow to consumers, hence the need to split. Same
  exposure risk applies here the moment we'd consider publishing.

### `com.voxpop.people.*` (RPC namespace)

Procedures and queries that operate on the directory. Modeled on
`app.bsky.contact.*`'s shape (RPC, no record types):

| Endpoint | Modeled on | Notes |
| :--- | :--- | :--- |
| `com.voxpop.people.importContacts` | `app.bsky.contact.importContacts` | Upload phone book → resolve against existing replier base |
| `com.voxpop.people.getMatches` | `app.bsky.contact.getMatches` | Return contacts that match an uploaded entry |
| `com.voxpop.people.mergeContacts` | `app.bsky.contact.defs#matchAndContactIndex` (object shape only) | "These two contacts are the same person" — writes to `mergedAliases` |
| `com.voxpop.people.removeData` | `app.bsky.contact.removeData` | Purge non-record state (merge graph, etc.) |
| `com.voxpop.people.startPhoneVerification` / `verifyPhone` | bsky's of the same name | Gate phone-based contact ops |

These are the operational surface. The records they read/write are the
`com.voxpop.people.contact` records from above.

## 7. Settings page — `app.bsky.actor.profile` decision

Open question for whenever the settings-page work happens. Two options:

### Option A: Mirror bsky's field names in our profile

Rename `com.voxpop.actor.profile.usageIntent` → `description`, add
`avatar` / `banner` / `pronouns` / `website` to our schema.

- **Pro:** Free interop with any bsky-ecosystem tooling that reads
  `app.bsky.actor.profile`-shaped records.
- **Con:** Modest disruption — `usageIntent` is in
  `packages/shared/types/records.ts` and read in a handful of places.
  The lexicon-alignment doc would need to be updated too.

### Option B: Treat `app.bsky.actor.profile` as a sibling we *also* honor

Keep our profile carrying the operational fields it has today (`handle`,
`usageIntent`, `rssFeed`). When the user has linked an atproto identity
and published a `app.bsky.actor.profile`, the settings page merges the
two — display fields come from bsky's profile, operational fields come
from ours.

- **Pro:** No data migration. Reuses the creator's existing bsky avatar
  / banner / pronouns instead of asking them to re-upload.
- **Pro:** Matches how `lexicon-community` thinks about cross-namespace
  composition — apps borrow primitives from neighboring namespaces
  rather than re-defining them.
- **Con:** Settings UI is more complex (two sources of truth). Need
  fallback semantics for users without a linked atproto identity.

**Tentative lean: Option B.** Lighter-touch, and the composition story
matches AT Protocol's direction of travel. But this is a decision to
make *when the settings-page redesign happens*, not now.

## 8. Bigger-picture observation — lexicons as the single source of truth

Reading bsky's source tree, every `/xrpc/*` endpoint they ship has a
lexicon JSON, and `lex-cli` generates the server types and client SDKs
from those JSONs. Their API is *fully lexicon-described*.

Vox Pop's `apps/core-api` could eventually adopt the same posture:
lexicon JSON → OpenAPI generation → docs site, instead of the current
arrangement where `docs/openapi.yaml` is hand-maintained alongside the
Hono route handlers.

This is **not on the punch list.** Captured here so it doesn't get
forgotten:

- Concrete trigger: the first time `docs/openapi.yaml` drifts from a
  shipped endpoint and a consumer hits a 404 / shape mismatch.
- Concrete predecessor: more of `apps/core-api` should be lexicon-
  defined first (currently only `com.voxpop.audio.prompt` and
  `com.voxpop.actor.profile` exist, and only `audio.prompt` is wired
  into the publish path).

## 9. Concrete deliverables when this gets picked up

When `apps/relationships/` is greenlit, the lexicon-side work is:

1. Author `lexicons/com/voxpop/people/contact.json` per § 6.
2. Author `lexicons/com/voxpop/people/{importContacts, getMatches,
   mergeContacts, removeData, startPhoneVerification, verifyPhone}.json`
   per § 6.
3. Update `lexicons/README.md`'s status table with the new entries.
4. Settle the § 7 settings-page question.
5. Decide whether `com.voxpop.people.contact` records actually publish
   to a PDS, or stay private to Vox Pop's Firestore. Companion question
   to Phase 4c's "should we actually publish to a PDS" gate — most of
   `apps/relationships/`'s data is PII and almost certainly *should not*
   publish.

## 10. Decision

**Do not author the lexicon JSONs yet.** This doc captures the prior-
art findings and the two-lexicon model so they're not re-derived from
scratch when `apps/relationships/` is on the near-term roadmap.

Concrete trigger to revisit: same as
`specs/people-enrichment-split.md` § 7 — when there's a first ask for
identity-merge UI, or cross-device CRM sync.

## 11. Interchange standard — vCard 4.0 / jCard (added 2026-06-06)

§§ 2–7 survey the **AT Protocol** prior art. They miss the older, more
universal layer: the **address-book interchange** standard that every
contact app already speaks. That's **vCard 4.0 ([RFC 6350](https://datatracker.ietf.org/doc/html/rfc6350))**,
with its JSON form **jCard ([RFC 7095](https://datatracker.ietf.org/doc/rfc7095/))**.
iOS Contacts, Android, Google Contacts, and Outlook all import/export
vCard — so it's the format Phase-2 **contact-sync** will literally
ingest. (Re-checked 2026-06: no atproto community lexicon has emerged
that models a contact directory, so we still define our own per § 6 —
but it should round-trip vCard.)

**Two complementary layers of "compatible":**

- **vCard/jCard = interchange** — import/export + device contact-sync. This
  is what makes us compatible with *contact apps*.
- **`com.voxpop.people.*` lexicon = federation/semantic** — portability
  across the atproto ecosystem (§ 6).

They don't compete: **design the contact lexicon to be vCard-mappable.**

**Field mapping (vCard 4.0 → our model):**

| Our field / need | vCard property | Notes |
| :--- | :--- | :--- |
| `notes` | `NOTE` | 1:1 |
| `tags` | `CATEGORIES` | 1:1 — the standard tag field |
| identity / merge | `UID` + `CLIENTPIDMAP`/`PID` | see below |
| external ids (phone/email) | `TEL` / `EMAIL` | what contact-sync imports |
| atproto handle / DID | `IMPP` / `URL` | network identity |
| display name | `FN` / `N` | |
| individual/group/org | `KIND` | |
| last-heard-from | `REV` | revision timestamp |
| relationships / grouping | `RELATED`, `MEMBER` | future |

**Merge prior art — `CLIENTPIDMAP`/`PID` beats `matchAndContactIndex`.**
§ 5b reached for bsky's `matchAndContactIndex` as the identity-merge
template. vCard's `UID` + `CLIENTPIDMAP`/`PID` mechanism is the older,
more mature answer to the *same* problem — CardDAV clients use it to
track which source each property came from and dedup the same person
synced from multiple devices. "Phone-only contact + @-handle contact are
the same person" is exactly that. Model merge on it.

**Decision (acted on 2026-06-06):** the live `PersonEnrichmentRecordSchema`
(`packages/shared/types/records.ts`) adopts a single vCard/URI-aligned
**`aliases`** set — scheme-prefixed identifiers (`uid:` / `did:` /
`handle:` / `tel:` / `mailto:`) — instead of the § 6 sketch's separate
`externalIds` + `mergedAliases`. One field generalizes across networks and
across the contact-sync import. When `com.voxpop.people.contact` is
authored (§ 9), keep a canonical vCard↔lexicon mapping table next to it so
import/export stays lossless, and reuse vCard's vocabulary (`NOTE`,
`CATEGORIES`, `UID`) for the field names where it maps 1:1.

## Sources

- AT Protocol contact namespace: <https://github.com/bluesky-social/atproto/tree/main/lexicons/app/bsky/contact>
- `app.bsky.contact.defs.json`: <https://raw.githubusercontent.com/bluesky-social/atproto/main/lexicons/app/bsky/contact/defs.json>
- `app.bsky.contact.getMatches.json`: <https://raw.githubusercontent.com/bluesky-social/atproto/main/lexicons/app/bsky/contact/getMatches.json>
- `app.bsky.actor.profile.json`: <https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/actor/profile.json>
- `app.bsky.graph.list.json`: <https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/graph/list.json>
- `app.bsky.graph.listitem.json`: <https://github.com/bluesky-social/atproto/blob/main/lexicons/app/bsky/graph/listitem.json>
- Bluesky custom-schemas guide: <https://docs.bsky.app/docs/advanced-guides/custom-schemas>
- vCard 4.0 (RFC 6350): <https://datatracker.ietf.org/doc/html/rfc6350>
- jCard — JSON format for vCard (RFC 7095): <https://datatracker.ietf.org/doc/rfc7095/>
- `lexicon-community/awesome-lexicons` registry: <https://github.com/lexicon-community/awesome-lexicons>
- Companion: [`specs/people-enrichment-split.md`](./people-enrichment-split.md)
- Companion: [`lexicons/README.md`](../lexicons/README.md)
