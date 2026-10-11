---
status: archived
last_validated: 2026-10-11
---

# Organizations — the access tier (archived 2026-10-11)

> **Archived.** The org design as it stood from 2026-08-06 to 2026-10-11, kept for its
> reasoning: why orgs are app-tier, the shared-audience access model, the 2026-08 spaces
> research. Superseded by [`../organizations.md`](../organizations.md), which gives orgs a DID
> and puts each prompt's replies in a reply space. Its § 12 Firestore blueprints predate the
> Neon migration and were never built.

> **Status:** Design, not built. The org *container* (CRUD, members, roles,
> invites, context switching) has shipped and works; nothing it contains is
> scoped by it. This spec covers the part that makes an org mean something.
> **Owner:** Brad. **Decisions recorded 2026-08-06** — see § 3.
> **Backend re-audited 2026-08-07**; § 2 still holds. Why orgs are *not* AT Proto
> private communities is recorded in § 11.
> **Companions:** [`data-separation.md`](../data-separation.md) (which tier owns
> what), [`archive/people-enrichment-split.md`](people-enrichment-split.md)
> (the CRM storage this builds on),
> [`docs/tech-debt.md`](../../docs/tech-debt.md) § Org-scoped prompts.
>
> **⚠️ Updated 2026-10-11: orgs get an identity on the protocol.** § 0 records
> Brad's decisions on ownership, reply access and reply spaces. They reverse
> parts of § 1, § 3, § 10 and § 11; each of those sections points back here.

---

## 0. Update 2026-10-11: orgs on AT Protocol

Decided by Brad on 2026-10-11, in a design review across Antiphony, Vox Pop and
Bardcast. The cross-repo reasoning, including the Antiphony and Phase 3 side, is in
antiphony's
[`specs/cross-repo-design.md`](https://github.com/bbthorson/antiphony/blob/master/specs/cross-repo-design.md).
Nothing here is built.

**The bet.** Vox Pop is betting that AT Protocol takes off and that being native to it
sets the product apart. A prompt is like a tweet: the poster wants it seen and answered
everywhere, so prompts stay public, outside any space, where relays, AppViews and
unfurls can reach them (§ 1's invariant stands).

### Decisions

| # | Decision | Replaces |
| :--- | :--- | :--- |
| D1 | **An org has its own DID.** Minted by Antiphony as a `did:plc` (antiphony `atproto-authority-model.md` D3). | § 10 "No org identity on the protocol" |
| D2 | **A prompt posted from the org account is owned by the org's DID; the person stays its author.** The newspaper model: the article lives at the paper, the byline is the reporter's. The org DID is the `at://` authority; the creator is the post's `authorId` / `authorDid`, which sit outside the record CID. When the creator leaves, the org keeps the prompt. | § 10 "No org-owned posts" (authorship stays individual, as § 10 wanted; custody moves to the org) |
| D3 | **A creator can always post as themselves, outside the org.** Those prompts are owned by the creator's own DID. Their profile lists everything they authored, including prompts the org owns, because authorship is on the post. | — |
| D4 | **Public prompt URLs carry the org: `voxpop.audio/{org}/{user}/{prompt}`,** with org branding on the page. The page is resolved by org and prompt id; the `{user}` segment is a readable label, redirected when a handle changes or the author leaves, so links never break. | The `/@handle/promptId` shape for org prompts |
| D5 | **Each prompt's replies live in a reply space for that prompt.** For an org prompt the space's authority is the **org's DID**, so the org keeps its replies as well as its prompts. Vox Pop keeps the map from reply ids to phone numbers and linked DIDs (antiphony D5), so an org's replies leave with opaque ids. | antiphony D2's "audience reply → the app's DID" row, for org prompts |
| D6 | **No guests.** Access to a prompt's replies never extends outside the org. The only outsiders are repliers, and they never see a prompt's replies or metadata. | — |
| D7 | **Reply access is a setting per prompt, defaulting from the org.** See "Reply access" below. | Refines § 3's "Play replies to a prompt they don't own: ❌" |

### Reply access

Two different things, kept apart:

- **Seeing prompts is a display filter, not a permission.** The inbox shows *My prompts*
  by default and *All org prompts* one click away, so nobody wades through teammates'
  prompts.
- **Hearing replies is the permission,** answered per prompt:
  - **The org sets a default** (owner or admin): its prompts' replies are either open to
    every member or private to the author. A newsroom might open them; an agency with
    separate clients might not.
  - **The author can change it on any prompt.**
  - **Private by default**, matching § 3: a replier answered a person, and nothing in the
    capture flow told them otherwise.
  - **A locked reply still shows in the CRM**: who replied, when and to which prompt, with
    **Request access**. The author approves. Never a transcript snippet or audio without
    access.
- **The capture surface says who will hear the reply** whenever it can reach more than
  the author ("Your reply goes to Acme's team"). This is § 9 Q1, and it now gates D7.

§ 3's shared-audience model is unchanged: the people list, rollups, notes and tags are
org-shared regardless of reply access.

### How the reply space works

```
space: at://{orgDid}/space/{root}.space.replies/{promptRkey}
reply: at://{orgDid}/space/{root}.space.replies/{promptRkey}/{orgDid}/dev.antiphony.audio.post/{rkey}
```

- **One space per prompt,** not per org: nothing that can change (like which org a prompt
  belongs to) is sealed into reply URIs.
- **The author segment is the authority's DID too**, never the replier's or the prompt
  author's. A replier verified by SMS has no DID; one whose phone matches a user with a
  linked DID gets it in the `authorDid` facet, correctable later.
- **Policies are `managing-app`.** Antiphony asks Vox Pop, and Vox Pop answers from this
  spec's tables: the prompt's author, plus org members when the prompt's replies are open,
  plus anyone the author approved. Antiphony never learns what an org is, so § 1's "the
  platform must never know it exists" still holds for the access model. `member-list`
  can't work: protocol members are DIDs, and repliers have none.
- **A personal prompt** gets the same per-prompt reply space under the creator's DID, or
  Vox Pop's DID until the creator has one. Same answer function, without the org rules.

### What this needs first

- **Antiphony:** a reply may be placed in a space when its parent prompt isn't in one
  (today replies must share their parent's space); minted org DIDs; spaces under an
  authority other than the tenant's app DID. All in antiphony's cross-repo design note.
- **Vox Pop:** `checkUserAccess` on the BFF, org DID minting at org creation, the reply
  access settings and request flow, and the § 4 index work this spec already plans.
- **Choose the space-type NSID root** (`com.voxpop` is the legacy root) before the first
  kept reply: it is sealed into reply URIs.

### Open

1. **Personal prompts' owner DID** before a creator links a DID: Vox Pop's DID, or a
   minted one (antiphony D3 mints by default).
2. **What an org gets on export:** replies with opaque ids (D5), or the id map too.
3. **Posting to Bluesky from an org's own handle** needs the org to have a PDS account.
   Not needed now: prompts already go to Bluesky as a URL and as a generated video.

---

## 1. Principle

**An organization is a Vox Pop app-layer access construct. It aggregates
relationship information across people who work together. The platform must
never know it exists.**

Both halves are load-bearing.

> **Amended 2026-10-11 (§ 0).** An org now has its own DID and owns the prompts
> posted from it (D1, D2). The platform still never knows what an org *is*: it
> sees a DID and spaces whose access Vox Pop decides. "Never Antiphony" below
> still holds for the access model, the index and every filter.

*Access, not authorship.* A post is always authored **by** the individual who
recorded it. An org never authors anything and never appears in a lexicon
record. What an org does is widen who may *see* a set of facts.

> **The prompt stays public. Always. (Invariant, Brad, 2026-09-13.)**
>
> An org scopes the **relationship data** — who replied, the CRM notes, tags,
> screening state — and never the prompt itself. A prompt is a public link you
> hand your audience: rendered by `apps/public`, unfurled on social, embeddable.
>
> This is stated as an invariant rather than left implicit because it **rules
> out a whole family of designs that otherwise look natural here**: org-private
> prompts, team-internal prompts, unlisted-by-default. Anything that makes a
> prompt's visibility depend on org membership contradicts it. If that is ever
> wanted, it is a new product decision and a new feature — not an extension of
> this spec, and not something to slip in alongside the org→post index.
>
> It also settles the shape of § 11: a "space" whose whole point is scoping
> visibility has nothing to scope here, which is the practical reason adopting
> one buys us nothing today. See the 2026-09-13 note there.

*Never Antiphony.* Organizations are a commercial-product concept — teams,
seats, billing, shared CRM. Pushing them into the open protocol would put a Vox
Pop permission model inside a record format that other apps have to implement.
This settles a question the tech-debt registry had filed as "blocked upstream"
since 2026-07-26: **there is no `?orgId=` filter coming on Antiphony's
`GET /posts`, and we should not ask for one.** The org→post relationship is app
data and lives in **Neon Postgres**, like every other app-tier fact. *(This read
"Firebase" until 2026-09-13; the Cloudflare migration moved app data to Neon and
deleted the Firestore database outright — the tier boundary the sentence is
about is unchanged.)*

The `orgId` facet already on `AudioPostRecordSchema` may stay as storage-level
denormalization. Nothing in this design **depends** on the platform being able
to read or filter it — and as of 2026-09-13 that independence matters more than
it did, because **the facet is not ours.** `packages/shared/types/audio.ts` is
now a thin re-export of `@antiphony/shared` (pinned at `0.5.0`), so the field is
declared upstream, on the platform's record. Writing a Vox Pop org id into it
would be the same tier violation as asking for the `?orgId=` filter, arriving
through a schema field instead of a query param. **Build the index in the app
tier; leave the facet alone.**

---

## 2. What exists today (audited 2026-08-06)

Worth stating precisely, because the gap is much narrower than it looks — and
narrower in a different place than the registry implied.

### Built and working

| Thing | Where |
|---|---|
| Org CRUD, members, roles, invites, view hydration | `packages/hosted/services/organizations.ts` (356 lines) |
| 13 REST routes (`/organizations/*`) | `apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts` (623 lines) |
| `OrganizationRecord` / `OrganizationMemberRecord` / `OrgInviteRecord` | `packages/shared/types/records.ts` |
| Membership denormalized onto the user | `UserRecord.orgMemberships: { [orgId]: role }` |
| Active-org custom claim + membership verification | `POST /api/v1/users/switch-org` (`users-actions.ts`) |
| Claims reaching the BFF | `c.get('viewerSession')` — `currentOrg`, `orgs` |
| Org switcher in the dashboard header | `OrgContextSwitcher.tsx` (renders only at 2+ orgs) |
| Settings section: membership list + "Soon" rows for create, members, org profile (stub, 2026-10-04) | `/settings/organizations`, `OrganizationSettings.tsx` |
| Public org profile route + page | `GET /organizations/slug/{slug}/profile`, `OrgPublicProfile.tsx` |

Roles are `owner` / `admin` / `member` on membership docs at
`organizations/{orgId}/members/{userId}`; invites at
`organizations/{orgId}/invites/{inviteId}` carry `admin` / `member` and a
`pending`/`accepted`/`expired`/`revoked` lifecycle.

### Missing — and this is the whole feature

**Org context changes nothing a user can see.**

- `GET /organizations/{orgId}/prompts` gates on membership, then returns the
  **viewer's own** prompts. Correct gate, wrong result set.
- `GET /organizations/slug/{slug}/profile` returns the org with `prompts: []`.
- `GET /api/v1/people` is viewer-scoped by construction. The `?orgId=` param was
  deliberately **not** carried over from core-api, and the projection at
  `people/{ownerUid}/items/{personUid}` has no org dimension. Its own header
  anticipates this exact work: *"when orgs land, the rollup gains an owner
  dimension rather than the read gaining a filter."*
- `CreatePromptRequestSchema` accepts `orgId` (`api-codecs.ts:107`, "explicit org
  context override") and **drops it** — the platform request it translates into
  has no slot for it, and no app-layer index catches it either.

So switching org today changes a label in the header and a React Query cache
key. Everything else resolves identically.

**There is also no create/manage UI at all** — not for the org, not for members,
not for invites. `/settings/organizations` is where it will land: as of
2026-10-04 it lists memberships and shows each management screen as a "Soon"
row, registered `comingSoon` in `packages/shared/types/settings.ts`. It is listed
on the settings hub for everyone, but only active on Creator Pro or for someone
already in an org; otherwise it leads with the `organizations.create` upsell. Every route above is reachable only by API. Recorded in
[`docs/feature-gates.md`](../../docs/feature-gates.md), which flags the same thing
from the gating angle: the client gate has no surface to attach to. Any real
rollout needs this UI; it is deliberately **not** in the phasing below, because
it's ordinary CRUD screens over routes that already work and it blocks nothing
architecturally.

---

## 3. The access model (decided 2026-08-06)

**Shared audience, private replies.**

> **Refined 2026-10-11 (§ 0, D7).** Replies stay private to the author by default,
> but the org can open its prompts' replies to all members, the author can change
> it per prompt, and a locked reply offers Request access. The row "Play replies to
> a prompt they don't own" now reads: per the prompt's setting.

> Members of an org see the same *people* — identity, contact history, how many
> times someone replied, who on the team they replied to, shared notes and tags.
> Playing a reply still requires being the author of the prompt it answers.

The line is: **facts about relationships are shared; the recordings are not.**

Why this line and not "shared inbox":

- It's what an access-and-aggregation construct actually needs. The value is
  "our org has talked to this person eleven times across four shows" — that's a
  join over rollups, not over audio.
- Reply reads are author-scoped everywhere today (read path, panels, signed
  audio URLs). Sharing playback means re-authorizing all of it, which is a
  materially larger change with a privacy story attached: a responder replied to
  **a person**, not to a company, and nothing in the capture flow told them
  otherwise. (See § 9 — the consent surface is an open question even under the
  narrow model.)
- It is a strict subset of "shared replies", so choosing it now doesn't
  foreclose that later.

**Notes and tags are org-shared when written in org context** (decided the same
day). Parallel private notebooks would defeat the point of a team CRM. Personal
context keeps writing personal notes; the two do not merge.

### Role capabilities

| | `member` | `admin` | `owner` |
|---|---|---|---|
| See the org's people list + rollups | ✅ | ✅ | ✅ |
| Read/write org-scoped notes + tags | ✅ | ✅ | ✅ |
| See the org's prompt list | ✅ | ✅ | ✅ |
| Play replies to a prompt they don't own | ❌ | ❌ | ❌ |
| Create a prompt under the org | ✅ | ✅ | ✅ |
| Invite / remove members, change roles | ❌ | ✅ | ✅ |
| Edit org profile | ❌ | ✅ | ✅ |
| Delete the org, transfer ownership | ❌ | ❌ | ✅ |

The bottom four rows are already implemented and enforced. The top five are the
new work.

---

## 4. Data model

Three additions. All app-tier Firebase, all additive — nothing existing changes
shape, and there is nothing to migrate.

### 4.1 The org→post index

```
organizations/{orgId}/prompts/{postId}
  { postId, authorUid, createdAt }
```

A subcollection alongside `members` and `invites`. Carries only what listing and
paging need, so an index scan never hydrates.

```
prompt_orgs/{postId}
  { orgId, authorUid }
```

The reverse pointer. Written in the same batch. It exists so the reply path can
answer "does this prompt belong to an org?" with a **single point read** rather
than a collection-group query — the same reasoning
`outbound/firebase/voicemail-routing.ts` documents for its `extensions` map.

### 4.2 The org dimension on the people rollup

```
org_people/{orgId}/items/{personUid}
  { personUid, totalReplies, firstReplyAt, lastReplyAt,
    memberCounts: { [memberUid]: number } }
```

Same shape as `people/{ownerUid}/items/{personUid}`, plus `memberCounts` — which
is the actual product: *who on the team this person has talked to*. Maintained
with `FieldValue.increment` exactly like the personal rollup, so concurrent
replies can't lose a count.

A separate collection rather than an `org:`-prefixed key inside `people/`.
Prefixing would let one query serve both, but it mixes two entity types with
two different authorization rules in one collection, which the security rules
then have to disentangle by string inspection.

**Both rollups are written.** An org prompt's reply lands in the author's
personal `people/` rollup *and* the org's. The personal rollup stays the
author's own truth and is unaffected by joining or leaving an org.

### 4.3 Scope key on person enrichments

Today: `enrichments/people/items/{viewerUid}_{targetUid}` via
`personEnrichmentId(viewer, target)`.

Generalize the first half from a viewer uid to a **scope id**:

- `{viewerUid}_{targetUid}` — personal, unchanged, no migration.
- `org:{orgId}_{targetUid}` — org-shared.

Firebase uids can't contain `:`, so the two namespaces can't collide. The
`/people/{targetUid}/notes` routes pick the scope from the caller's active-org
claim after a membership check.

`PersonEnrichmentRecord` gains `updatedBy` (uid) and keeps `updatedAt`. A shared
free-text `notes` field is last-write-wins, which is tolerable for a small team
and honest if the UI shows who last touched it — but see § 9.

---

## 5. Write paths

### Prompt create

`POST /api/v1/prompts` already accepts `orgId`. Make it mean something:

1. If `orgId` is present, assert the author is a **member** of it (`getMemberRole`
   — reuse, don't reinvent; `assertOwnedPrompt` is the wrong guard, this is
   membership not ownership). Non-member → 403.
2. Create the post upstream exactly as today. The platform request is unchanged —
   no new field crosses the boundary.
3. On success, batch-write `organizations/{orgId}/prompts/{postId}` +
   `prompt_orgs/{postId}`.

Step 3 is best-effort-with-logging or transactional? **Transactional-ish:** if
the index write fails after the post exists, the prompt is real but invisible to
the org, which is a silent wrong answer rather than a loud failure. Fail the
request and surface it; the orphaned post is recoverable by re-issuing the index
write, and the alternative is a class of bug this codebase has been bitten by
repeatedly (correct code, absent data, silent).

### Reply create

`createReplyOrchestrated` (`lib/reply-creation.ts`) already resolves the thread's
**root author** and calls `recordPersonReply` (`:216`), skipping self-replies.
Extend `recordAudienceReplyBestEffort`:

1. Point-read `prompt_orgs/{rootPostId}`.
2. If absent → personal rollup only, exactly as today.
3. If present → also increment `org_people/{orgId}/items/{personUid}`, bumping
   `memberCounts[rootAuthorUid]`.

Best-effort, non-blocking, off the response path — same contract the personal
rollup already has. A dropped org increment is a wrong count, not a lost reply.

**No backfill.** Like the people projection before it, this starts empty and
fills from the first org-context reply. Historical replies predate any org
context and there is nothing to reconstruct them from.

---

## 6. Read paths

### `GET /organizations/{orgId}/prompts`

Membership gate (already correct) → page the index subcollection by `createdAt`
desc → hydrate each `postId` via `GET /api/v1/posts/{id}`, which the BFF already
calls in `prompts.ts` and `audio-upload-pending.ts`. Pagination is **app-side**:
the cursor is an index doc key, not an Antiphony cursor.

Cost: N point reads instead of one filtered query, N ≤ page size. For an org's
prompt list — tens of items — that is the right trade against putting a
permission concept in the protocol. A `404` on hydrate means the post was
deleted upstream: drop the row (and prune the index entry), the same tolerance
the composed views already have for missing enrichment.

### `GET /organizations/slug/{slug}/profile`

Same index, filtered to public/live prompts. Fills in the `prompts: []` that
currently ships.

### `GET /api/v1/people`

Reads `org_people/{orgId}/items/*` instead of `people/{uid}/items/*` when the
caller has an active org claim **and** membership verifies. Response shape
(`EnrichedReplier`) is unchanged except for the added per-member breakdown, so
the existing People UI keeps working; the org view is a different source, not a
different contract.

The `?orgId=` query param stays gone. Scope comes from the verified claim, never
from a caller-supplied parameter — that's what made the old core-api endpoint
need an explicit IDOR guard.

### Everything reply-shaped

Unchanged. Author-scoped, per § 3.

---

## 7. Authorization

Two rules, and they're different, which is the point:

- **Org-scoped reads** (`org_people/*`, the prompt index, org enrichments):
  membership in the org, taken from the verified token's claims and re-checked
  server-side against membership docs. Never from a request parameter.
- **Reply content** (audio URLs, transcripts, detail panels): authorship of the
  parent prompt. Untouched by any of this.

The claim is a cache, not the authority. `switch-org` already re-denormalizes
the full `orgs` map from membership docs on every switch, specifically so claims
can't drift; org-scoped reads should verify membership rather than trusting a
stale claim on a long-lived session. Membership removal must be effective
immediately, not at next token refresh.

> ⚠️ **Stale as written — there are no Firestore rules any more.** Firestore,
> `firestore.rules` and its emulator suite were retired with the Neon migration
> (#914; the last dead rules test went 2026-09-05). The *requirement* survives
> the storage change: `organizations/{orgId}/prompts`, `prompt_orgs` and
> `org_people` still need a membership gate, but it is enforced in the BFF's
> route handlers against Postgres, not in a declarative rules file. Whoever
> builds this phase owes § 12.3 a rewrite in those terms.

---

## 8. Phasing

Each phase is independently shippable and leaves the product coherent.

| Phase | What | Visible? |
|---|---|---|
| **1** | Write side: `orgId` on prompt create → index + reverse pointer. Membership gate. | No — but stops discarding the data |
| **2** | Org prompt reads: `{orgId}/prompts` and the public profile serve the index. | Yes — orgs stop lying |
| **3** | `org_people` rollup on the reply path + org-scoped People tab. | Yes — the actual feature |
| **4** | Org-scoped notes/tags via the enrichment scope key. | Yes — team CRM |
| **—** | Org create/manage UI. Orthogonal, needed for real rollout, blocks nothing. | Yes |
| **—** | Billing reconciliation, domain auto-join, shared replies. Deferred; see § 9. | — |

Phase 1 alone closes the § Org-scoped prompts tech-debt row's *write* half;
phase 2 closes it entirely.

---

## 9. Open questions

1. **Consent surface.** A responder replies to a person. Under this model their
   name, reply history, and any notes become visible to that person's whole org.
   Nothing in the capture flow says so, and the privacy policy doesn't mention
   orgs. Needs a decision before phase 3 ships to real orgs — probably a line on
   the capture surface and in the policy, not a consent gate.
2. **Shared-note concurrency.** `notes` is one free-text field. Org-shared makes
   it multi-author last-write-wins. Options: leave it (show `updatedBy` and
   accept it), append-only entries with attribution, or per-member notes plus a
   shared field. Only worth solving if a team actually collides.
3. **Departure semantics.** When a member leaves, their contribution stays in
   `memberCounts` (the org's aggregate is historically true) and their personal
   rollup is untouched. Do their org-scoped *notes* stay? Assumed yes — they were
   written to the org. Confirm.
4. **Do org prompts appear on members' personal profiles?** A prompt is authored
   by an individual, so presumably yes, and the org listing is additional rather
   than exclusive. Confirm before phase 2.
5. **Billing.** Org creation is still ungated (`organizations.create` in
   [`docs/features.yaml`](../../docs/features.yaml) is `planned`, blocked on there
   being no create/manage UI for a gate to attach to). New orgs now default to
   `tier: 'free'` — they defaulted to `business`, the entry *paid* tier, until
   2026-08-13, which would have made an org-tier gate admit every org ever
   created. Orgs written before that flip still carry `business` and still need
   the backfill ([`docs/tech-debt.md`](../../docs/tech-debt.md) § Org tier billing
   reconciliation). This spec still assumes nothing about tiers.
6. **Identity merge across the org.** `enrichments/people/items` merge-maps are
   per-viewer. If two members have merged the same phone↔uid pair differently,
   the org view has to pick one. Deferred with the cross-device merge work
   ([`archive/people-enrichment-split.md`](people-enrichment-split.md)).

---

## 10. What this deliberately does not do

> **Amended 2026-10-11 (§ 0).** The first and third bullets are superseded: an org
> has a DID (D1) and owns the prompts posted from it, with the creator as author
> (D2). The second is refined by D7. "No backfill" stands.

- **No org identity on the protocol.** No org records, no `?orgId=` filter, no
  lexicon change, no request to `bbthorson/antiphony`. If a future feature seems
  to need one, that's a signal the feature belongs in the app tier.
- **No shared reply playback.** § 3. Revisitable, deliberately not now.
- **No org-owned posts.** Authorship stays individual, permanently. An org is a
  lens over posts, never their author.
- **No backfill.** Rollups and indexes start empty and fill forward.

---

## 11. Prior art: atproto permissioned data ("spaces")

> **Superseded in part, 2026-10-11 (§ 0).** The conclusion that orgs are not
> spaces still holds: an org is not a space. But each *prompt's replies* now get a
> space (D5), with the org's rules answering who may hear them, which is the
> "gated non-public audio" this section said spaces were for. The org itself
> never appears in the protocol as a space.

> **Re-confirmed 2026-09-13 (Brad):** *"we probably don't need to adopt spaces
> right now, but we can definitively say that the prompt should stay public."*
> The second half is the stronger statement and is recorded as an invariant in
> § 1. It removes the motive as well as the blocker: a space scopes visibility,
> and the thing someone would reach for a space to scope — the prompt — is
> public by rule. What an org scopes is the relationship data, which is app-tier
> and needs no protocol primitive. **Conclusion below stands.**

> **Researched 2026-08-07; re-validated 2026-08-21** against the spaces alpha
> (see the alpha update below). Recorded because "shouldn't orgs just be AT
> Proto private communities?" is a reasonable question that will keep coming up,
> and because the answer moved recently. **Conclusion: unchanged — no, and
> nothing here blocks on it.** Read § 10 first — this section qualifies it rather than reversing it.

### What exists

The spec is **Proposal 0016, "Permissioned Data"**, in
[`bluesky-social/proposals`](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data)
([PR #94](https://github.com/bluesky-social/proposals/pull/94), opened
2026-06-23, merged 2026-07-03). It postdates the June press coverage of
Bluesky's Communities feature, which is why searching from those articles
doesn't find it.

"Merged" overstates its authority. That repo is self-described as *"an informal
collection of proposals which we have published for feedback"* with *"no
official process,"* and the proposal text still calls itself *"a proposal, not
the final specification."* Implementation is *"rough sketches on a public
branch"* that *"should not be over-indexed upon."*

The primitive is a **space**, not a "community":

- A space = space authority (the DID controlling it) + space type (an NSID) +
  space key.
- Each participant hosts **one permissioned repo per space, on their own PDS**.
  Data is partitioned across many PDSes; authority is centralized in the space
  authority.
- Record URIs: `at://{spaceDid}/space/{spaceType}/{skey}/{authorDid}/{collection}/{rkey}`
- XRPC namespace `com.atproto.space`; group management under
  `com.atproto.simplespace` — member lists, `addMember`/`removeMember`, policies
  (`member-list` / `public` / `managing-app`), app allowlists.
- OAuth scopes `space:<spaceType>[?authority=<did>][&skey=<skey>]`, actions
  `read` / `read_self` / `create` / `update` / `delete` plus management.
- Currently: a **single** space owner, **no delegation**, and permission
  granularity of only read/write.

Bluesky's Communities product (public / invite-only / private tiers) was
announced June 2026 for "sometime in 2026" and has not shipped as of this
writing. Group chats shipped 2026-06-11.

### Alpha update (2026-08-21)

The work shipped an alpha and picked up its final name — **"atproto spaces"**
([announcement](https://atproto.com/blog/atproto-spaces-alpha)). It is the same
Proposal 0016 line of work (private data → permissioned data → buckets →
spaces), now with running code: published SDKs, a sample app, a hosted dev PDS,
and a tagged `ghcr.io/bluesky-social/atproto:pds-spaces-alpha` image that
self-hosters can run against the reference PDS with no new configuration.
Iteration continues through the fall with a stated goal of launching "later this
year."

The one real design addition is auth. Entering a space is now two steps: the
user's PDS issues a 60-second single-use delegation token attesting that an app
acts for that user, and the space authority decides whether the user may enter
and issues a credential bound to a key only that app holds. That is a genuinely
better story than the proposal had, and it is the part worth watching.

**None of the three reasons below moved.**

1. Still **not encrypted**. "Access control, not confidentiality" remains the
   stated design — data in a space is readable by the hosting server and by any
   app admitted to it, deliberately, so search and moderation keep working.
2. Still the **wrong layer** for what an org is here.
3. Still **single owner, no delegation, read/write-only granularity**. The fix
   in flight is a community project — [the Arbiter](https://zicklag.leaflet.pub/3mjrvb5pul224),
   a standardized XRPC membership-list service — not shipped protocol. So the
   trade-down is unchanged and now carries an outside dependency for the group
   management we already have.

And the maturity warning is explicit: alpha, not for production, breaking
changes expected, database schemas changing *without clean migrations*. In
August the dependency was a proposal that might move; it is now a moving
implementation with a hard "anything you build will likely need revising."

### Where spaces would actually fit — and it is not orgs

Worth recording so the "but what about spaces" question lands somewhere useful
next time. The thing spaces solve that we have no answer for is **gated
non-public audio**: subscriber-only posts, or the shared reply playback § 3
deliberately punted on. Antiphony posts are public lexicon records; there is no
visibility dimension in the audio schema at all. If we ever want "this recording
is readable by these DIDs, still portable, still interoperable," a space is the
right primitive and there is no cheaper way to get it.

Two consequences:

- **That is an Antiphony question, not a Vox Pop one.** Who may sync which audio
  records is a fact about where the bytes live — platform tier, so it belongs in
  `bbthorson/antiphony`. Adopting spaces *here*, for orgs, would put a Vox Pop
  permission model back into the protocol, which § 1 forbids.
- **It would not deliver the org feature anyway.** Shared audience / private
  replies is a join over rollups (§ 4.2 `org_people/{orgId}/items/{personUid}`,
  `memberCounts`) — not over audio. Spaces would gate playback if we ever
  reversed § 3; they do nothing for the part being built.

### Why orgs are not spaces

**1. Spaces are access control, not confidentiality.** The proposal says so
explicitly — servers can read the data, deliberately, so search and moderation
keep working. It is not E2EE. That collides with § 3: our model is *facts about
relationships are shared; the recordings are not*. A space would scope who may
*read* a record, but the hosting server still can. If our promise to creators is
stronger than "the host can see it," spaces do not deliver it on their own.

**2. Different layers.** An org here is a **billing and access** construct —
seats, roles, who may see which relationship facts. A space is a **data
distribution** construct — where records live and who may sync them. Adopting
spaces would not answer a single question in § 3–§ 7; it would answer "where
does the data sit," which § 10 has already decided (with us, in the app tier).

**3. It is a trade *down* on our own model, today.** Single owner, no
delegation, read/write-only granularity is strictly thinner than the
`owner`/`admin`/`member` roles in § 2, and thinner than the role capabilities
table in § 3. We would lose expressiveness and gain a moving dependency.

### What we would reuse, if we ever do

Keep the **membership list as the single source of truth**
(`organizations/{orgId}/members/{userId}`, § 4). It projects cleanly onto
`com.atproto.simplespace`'s `addMember`/`removeMember` if we ever want the
shared-audience data plane (§ 4.2) to live in a space. Nothing in the current
design forecloses that, and no work is needed now to keep the door open.

The natural mapping, recorded so it need not be re-derived: org → space,
authority = an org DID we would have to mint (we do not have one — see § 10),
space type = an NSID we would define, members = `simplespace` member list,
invites = member-list operations rather than the `invites` subcollection.

### Consequence for invites

**Invite design does not block on this.** Design invites for seats and billing
now. The one thing to preserve is the membership list as source of truth, which
we already do. Revisit only when the spec has a stable implementation *and* a
concrete product need pulls the data plane onto the protocol.

---

## 12. Implementation Blueprints (Phases 1 & 2)

Ready-to-use TypeScript and Zod definitions to simplify building Phase 1 & 2.

### 12.1 Schemas & Types (`packages/shared/types/records.ts`)

```typescript
// Index entry under organizations/{orgId}/prompts/{postId}
export const OrgPromptIndexRecordSchema = z.object({
  postId: z.string(),
  authorUid: z.string(),
  createdAt: z.string(), // ISO timestamp
});
export type OrgPromptIndexRecord = z.infer<typeof OrgPromptIndexRecordSchema>;

// Reverse lookup pointer under prompt_orgs/{postId}
export const PromptOrgRecordSchema = z.object({
  orgId: z.string(),
  authorUid: z.string(),
  createdAt: z.string(),
});
export type PromptOrgRecord = z.infer<typeof PromptOrgRecordSchema>;
```

### 12.2 Indexing Helpers (`packages/hosted/services/organizations.ts`)

```typescript
/**
 * Write org prompt index + reverse pointer on prompt creation (Phase 1).
 * Transactional batch write to ensure index consistency.
 */
export async function indexPromptForOrg(
  db: Firestore,
  params: { orgId: string; postId: string; authorUid: string }
): Promise<void> {
  const { orgId, postId, authorUid } = params;
  const createdAt = new Date().toISOString();

  const orgPromptRef = db
    .collection('organizations')
    .doc(orgId)
    .collection('prompts')
    .doc(postId);

  const reverseRef = db.collection('prompt_orgs').doc(postId);

  const batch = db.batch();
  batch.set(orgPromptRef, { postId, authorUid, createdAt });
  batch.set(reverseRef, { orgId, authorUid, createdAt });
  await batch.commit();
}

/**
 * Read page of prompt IDs for an org (Phase 2).
 */
export async function getOrgPromptIds(
  db: Firestore,
  orgId: string,
  options: { limit?: number; startAfterCreatedAt?: string } = {}
): Promise<Array<{ postId: string; createdAt: string }>> {
  let query = db
    .collection('organizations')
    .doc(orgId)
    .collection('prompts')
    .orderBy('createdAt', 'desc')
    .limit(options.limit ?? 20);

  if (options.startAfterCreatedAt) {
    query = query.startAfter(options.startAfterCreatedAt);
  }

  const snap = await query.get();
  return snap.docs.map(doc => ({
    postId: doc.id,
    createdAt: doc.data().createdAt,
  }));
}
```

### 12.3 Firestore Security Rules (`firestore.rules`)

```declarative
// Org prompt index rules
match /organizations/{orgId}/prompts/{postId} {
  allow read: if isOrgMember(orgId);
  allow write: if isOrgMember(orgId);
}

match /prompt_orgs/{postId} {
  allow read: if isAuthenticated();
  allow write: if isAuthenticated();
}

// Org people rollups
match /org_people/{orgId}/items/{personUid} {
  allow read: if isOrgMember(orgId);
  allow write: if isOrgMember(orgId);
}
```

