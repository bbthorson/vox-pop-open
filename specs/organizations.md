---
status: draft
last_validated: 2026-11-01
---

# Organizations

> **Status:** design, decided 2026-10-11. The org *container* (CRUD, members, roles,
> invites, context switching) ships and works; nothing it contains is scoped by it yet. The
> first slice of phase 5 is built: **reply spaces for personal prompts** (§ 5, § 6).
> **Revised 2026-11-01** (Antiphony's [`specs/audio-service-and-groups.md`](https://github.com/bbthorson/antiphony/blob/master/specs/audio-service-and-groups.md)):
> an org is an **atmospheric group**, so its identity, profile, members and roles follow the
> opensocial.group model (§ 5, "The org as a group"). Reply access, the CRM and billing stay Vox
> Pop's. Antiphony becomes an audio service, so it no longer mints the org's DID.
> **Owner:** Brad. **Companions:** [`data-separation.md`](data-separation.md) (which tier owns
> what), [`archive/people-enrichment-split.md`](archive/people-enrichment-split.md) (the CRM
> storage this builds on), and Antiphony's
> [`atproto-authority-model.md`](https://github.com/bbthorson/antiphony/blob/master/specs/atproto-authority-model.md)
> (D7, D8) and
> [`cross-repo-design.md`](https://github.com/bbthorson/antiphony/blob/master/specs/cross-repo-design.md)
> for the platform side. The earlier design, and the research behind it, is in
> [`archive/organizations-2026-09.md`](archive/organizations-2026-09.md).

---

## 1. Principle

**An org is a team that publishes together and shares an audience.** It has its own identity
on AT Protocol, owns what it publishes, and decides who on the team hears what.

- **The org owns; the person authors.** A prompt posted from the org account belongs to the
  org, and stays with it when the creator leaves. The creator is its author, recorded on the
  post itself. The newspaper model: the article lives at the paper, the reporter is the byline.
- **The prompt stays public. Always.** A prompt is like a tweet: the poster wants it seen and
  answered everywhere, on the web and across AT Protocol. Nothing about org membership makes a
  prompt private, unlisted or team-internal. That would be a new product decision, not an
  extension of this spec.
- **Replies are private, and the org decides who on the team hears them.** Facts about the
  audience (who replied, how often, notes and tags) are shared across the org; recordings are
  heard per the prompt's setting (§ 3).
- **Antiphony never learns what an org is.** It sees a DID that owns posts, and spaces whose
  access Vox Pop decides. Roles, membership, billing and the CRM are app data in Neon Postgres.
  There is no `?orgId=` filter on Antiphony and no org field in a lexicon.

## 2. What exists today

| Thing | Where |
|---|---|
| Org CRUD, members, roles, invites, view hydration | `packages/hosted/services/organizations.ts` |
| REST routes (`/organizations/*`) | `apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts` |
| `OrganizationRecord` / `OrganizationMemberRecord` / `OrgInviteRecord` | `packages/shared/types/records.ts` |
| Membership denormalized onto the user (`UserRecord.orgMemberships`) | same |
| Active-org claim + membership verification (`POST /api/v1/users/switch-org`) | `apps/vox-pop-api/src/adapters/inbound/rest/users-actions.ts` |
| Org switcher in the dashboard header (renders at 2+ orgs) | `OrgContextSwitcher.tsx` |
| A memberships list in personal settings, shown on the hub only to members | `/settings/organizations` (registered in `packages/shared/types/settings.ts`); see § 11 |
| Public org profile route + page | `GET /organizations/slug/{slug}/profile`, `OrgPublicProfile.tsx` |
| A reply space per prompt; every reply's audio uploaded into it and the reply created there | `apps/vox-pop-api/src/lib/reply-space.ts`, `apps/vox-pop-api/src/lib/reply-creation.ts` |

Roles are `owner` / `admin` / `member`; invites carry `admin` / `member` with a
`pending` / `accepted` / `expired` / `revoked` lifecycle.

**What's missing is the whole feature: org context changes nothing a user can see.**
`GET /organizations/{orgId}/prompts` returns the viewer's own prompts; the public org profile
returns `prompts: []`; `GET /api/v1/people` is viewer-scoped; `CreatePromptRequestSchema`
accepts `orgId` and drops it. There is no create or manage UI. See
[`docs/feature-gates.md`](../docs/feature-gates.md) for the gating side.

## 3. Access

### Role capabilities

| | `member` | `admin` | `owner` |
|---|---|---|---|
| See the org's people list + rollups | ✅ | ✅ | ✅ |
| Read/write org-scoped notes + tags | ✅ | ✅ | ✅ |
| See the org's prompt list | ✅ | ✅ | ✅ |
| Hear replies to a teammate's prompt | per the prompt's setting | per the prompt's setting | per the prompt's setting |
| Create a prompt from the org account | ✅ | ✅ | ✅ |
| Set the org's default reply access | ❌ | ✅ | ✅ |
| Invite / remove members, change roles | ❌ | ✅ | ✅ |
| Edit the org profile | ❌ | ✅ | ✅ |
| Delete the org, transfer ownership | ❌ | ❌ | ✅ |

The bottom three rows are implemented and enforced today.

### Shared audience

Members see the same **people**: identity, contact history, how many times someone replied,
who on the team they replied to, and shared notes and tags. The value is "our org has talked to
this person eleven times across four shows", which is a join over rollups, not over audio.

**Notes and tags are org-shared when written in org context.** Personal context keeps writing
personal notes; the two don't merge.

### Who hears replies

Two different things:

- **Seeing prompts is a display filter.** The inbox shows *My prompts* by default and *All org
  prompts* one click away.
- **Hearing replies is the permission**, set per prompt:
  - **The org sets a default** (owner or admin): its prompts' replies are open to every member,
    or private to the author. A newsroom might open them; an agency with separate clients might
    not.
  - **The author can change it on any prompt.**
  - **Private is the default**, because a replier answered a person and nothing told them
    otherwise.
  - **A locked reply still shows in the CRM**: who replied, when, and to which prompt, with
    **Request access**. The author approves. Never a transcript snippet or audio without access.
- **No guests.** Access to a prompt's replies never extends outside the org. The only
  outsiders are repliers, and they never see a prompt's replies or metadata.
- **The capture surface says who will hear the reply** whenever more than the author can
  ("Your reply goes to Acme's team"). This gates opening any org's replies to its members.

## 4. Data model (app tier, Neon Postgres)

All additive; nothing existing changes shape.

- **Org → prompt index:** `(orgId, postId, authorUid, createdAt)`, enough to list and page an
  org's prompts without hydrating. **Reverse pointer:** `postId → (orgId, authorUid)`, so the
  reply path answers "does this prompt belong to an org?" with one point read.
- **Org people rollup:** per `(orgId, personUid)`: `totalReplies`, `firstReplyAt`,
  `lastReplyAt`, and `memberCounts` (who on the team this person has talked to). Kept beside the
  personal rollup, not merged into it: the two have different authorization rules. Both are
  written for an org prompt's reply; the personal rollup is unaffected by joining or leaving.
- **Scoped person enrichments:** the enrichment key's first half generalizes from a viewer uid
  to a scope: `{viewerUid}_{targetUid}` (personal, unchanged) or `org:{orgId}_{targetUid}`
  (org-shared). `PersonEnrichmentRecord` gains `updatedBy`.
- **Prompt reply access:** per prompt, `open to org` or `private`, defaulting from the org's
  setting; plus the people the author approved through Request access.
- **Org identity:** the org's DID, once minted (§ 5).

## 5. On AT Protocol

### Identity and ownership

| Prompt posted | `at://` authority | Author | Kept by |
| :--- | :--- | :--- | :--- |
| From the org account | the org's DID | the creator (`authorId`, `authorDid`) | the org |
| Personally | Vox Pop's app DID (`did:web:did.voxpop.audio`) | the creator | Vox Pop |

- **An org's DID is a `did:plc` group DID**, with Vox Pop holding the top rotation key on the
  org's behalf until the org claims it (a paid upgrade: the key plus a custom handle). Minted
  lazily, at the org's first kept post, so throwaway orgs don't become permanent identities.
  *Revised 2026-11-01:* the group host mints it, not Antiphony; which group host is still open.
- **Personal prompts are owned by Vox Pop's DID**, even though every creator signs in with their
  own AT Protocol account. Antiphony can hold records only under a DID whose document names it,
  and a creator's DID names their own PDS. The creator is the author; Vox Pop may also publish a
  copy to the creator's own PDS (opt-in).
- **A creator can always post as themselves**, outside the org. Their profile lists everything
  they authored, including prompts the org owns, because authorship is on the post.
- **Public prompt URLs carry the org:** `voxpop.audio/{org}/{user}/{prompt}`, with org branding.
  The page is resolved by org and prompt id; `{user}` is a readable label, redirected when a
  handle changes or the author leaves, so links never break. Personal prompts keep
  `voxpop.audio/@{handle}/{prompt}`.
- **Prompts reach AT Protocol as public records**, and reach Bluesky as a link and a generated
  video (Bluesky has no audio posts). Posting from an org's own Bluesky handle would need a PDS
  account for the org: not now.

### The org as a group

Decided 2026-11-01. An org is an atmospheric group (the opensocial.group proposal): a DID that
no member owns, with permissioned spaces under it. The team then isn't locked into Vox Pop: the
same group, members and roles work in any other atproto app that supports groups.

| Org piece | In the group model |
| :--- | :--- |
| Public org profile (`OrgPublicProfile.tsx`) | the group's **meta** space, publicly readable |
| Roles `owner` / `admin` / `member` (§ 3) | the group's roles, in its **members** space |
| An invite by handle or DID, and accepting it (§ 11) | the group's membership record, plus the member's acceptance record |
| Admins editing the profile or managing members | admins act as the group's DID with their own accounts, under credentials scoped to their roles |

- **The members space becomes the source of truth for membership.** The Postgres org tables and
  `UserRecord.orgMemberships` become an index built from it, so another app's view of the team
  can't drift from Vox Pop's.
- **Reply access stays Vox Pop's.** Flat roles can't say "private to the author", "open on this
  prompt" or "people the author approved", so reply spaces keep `managing-app` policies.
- **Not in the group:** the people database, notes, tags, rollups and billing. They're about
  phone-number people and covered by Vox Pop's privacy promises, so they stay in Postgres. A group
  space would expose them to every app the group uses.
- **"Antiphony never learns what an org is" (§ 1) still holds.** The group host learns members
  and roles. Antiphony, now an audio service, sees an authority DID and the spaces it's allowed
  to read.

### Reply spaces

Each prompt's replies live in an atproto space for that prompt, owned by the prompt's
authority, so the org keeps its replies as well as its prompts:

```
prompt:       at://{authority}/dev.antiphony.audio.post/{promptRkey}           (public)
reply space:  at://{authority}/space/audio.voxpop.space.replies/{promptRkey}
reply:        at://{authority}/space/audio.voxpop.space.replies/{promptRkey}/{authority}/dev.antiphony.audio.post/{rkey}
```

- **One space per prompt**, never per org: nothing that can change, such as which org a prompt
  belongs to, is sealed into reply URIs.
- **The author segment is the authority's DID**, never the replier's. A replier verified by SMS
  has no DID; one whose phone matches a user with a linked DID gets it in the `authorDid` facet,
  correctable later. *2026-11-01:* this follows the cross-app rule that the publisher keeps what
  outsiders send. A replier is answering a publisher, not joining the org, so the reply is the
  org's (or Vox Pop's), however the replier signed in.
- **Repliers may sign in with AT Protocol** as well as by SMS code (decided 2026-11-01). It
  fills `authorDid` and changes nothing about who keeps the reply. It is also a natural way to let
  a replier hear their own reply (open question 6). Whether unverified replies are allowed is a
  separate screening question. Vox Pop keeps the map from reply ids to phone numbers and DIDs, so an org's
  replies carry opaque ids if they ever leave.
- **Policies are `managing-app`.** Antiphony asks Vox Pop, and Vox Pop answers from § 3: the
  prompt's author, org members when the prompt's replies are open, and people the author
  approved.
- **The NSID root is `audio.voxpop`**, the reverse of `voxpop.audio`. It replaces the legacy
  `com.voxpop` root, which names a domain Vox Pop doesn't control.
- Spaces are access control, not encryption: Antiphony can read replies, as it can today.

## 6. Write paths

### Prompt create

`POST /api/v1/prompts` already accepts `orgId`. Make it mean something:

1. If `orgId` is present, assert the author is a **member** (`getMemberRole`; this is
   membership, not ownership). Non-member → 403.
2. If the org has no DID yet, have Antiphony mint it.
3. Create the post under the right authority (org DID, or Vox Pop's for a personal prompt),
   with the creator as the acting actor, then create its reply space
   (`PUT /api/v1/spaces/audio.voxpop.space.replies/{promptRkey}`).
4. Write the org → prompt index and reverse pointer, and the prompt's reply access from the
   org's default.

If the index write fails after the post exists, fail the request and surface it: a prompt that
is real but invisible to its org is a silent wrong answer.

### Reply create

`createReplyOrchestrated` (`apps/vox-pop-api/src/lib/reply-creation.ts`) already resolves the
thread's root author and updates the personal rollup. Add:

1. Upload the reply's audio into the prompt's reply space, and create the reply there.
2. Point-read the reverse pointer. If the prompt belongs to an org, also increment the org
   people rollup, bumping `memberCounts[rootAuthorUid]`. Best-effort and off the response path,
   like the personal rollup: a dropped increment is a wrong count, not a lost reply.

**No backfill.** Rollups and indexes start empty and fill forward.

## 7. Read paths

- **`GET /organizations/{orgId}/prompts`:** membership gate, page the index by `createdAt`
  desc, hydrate each post from Antiphony (N point reads, N ≤ page size). Pagination is app-side.
  A 404 on hydrate means the post was deleted upstream: drop and prune the row.
- **`GET /organizations/slug/{slug}/profile`:** the same index, live prompts only.
- **`GET /api/v1/people`:** the org rollup when the caller has an active org claim and
  membership verifies; the response gains the per-member breakdown. Scope comes from the
  verified claim, never a query parameter.
- **Reply content** (audio URLs, transcripts, detail panels): the prompt's reply access (§ 3).
  Playback URLs come from Antiphony signed and expiring, because the reply is in a space.

## 8. Authorization

- **Org-scoped reads** (the prompt index, the org rollup, org enrichments): membership, taken
  from the verified session's claims and re-checked against membership rows. Never from a
  request parameter. Removal is effective immediately, not at the next token refresh.
- **Reply content:** the prompt's reply access, answered by one function that serves both the
  BFF's own reads and Antiphony's `checkUserAccess` calls, so the two can't disagree.

## 9. Phasing

| Phase | What | Visible? |
|---|---|---|
| **1** | Write side: `orgId` on prompt create → index + reverse pointer; membership gate | No, but stops discarding the data |
| **2** | Org prompt reads: the org's prompt list and the public profile | Yes: orgs stop lying |
| **3** | Org people rollup on the reply path + org-scoped People tab | Yes: the actual feature |
| **4** | Org-scoped notes and tags | Yes: team CRM |
| **5** | Reply spaces for every prompt; reply access settings and Request access; the capture-surface line | Yes. Reply spaces for personal prompts are built; the rest is not |
| **6** | Org DIDs: minting at the first kept org post, prompts under the org's authority, org URLs and branding | Yes |
| — | Org create/manage UI, as the org's own settings (§ 11). Ordinary CRUD over routes that already work; blocks nothing | Yes |

**Phase 5 as built (2026-10-11), personal prompts only.** Prompt create `PUT`s the prompt's
reply space with both policies `managing-app`; the prompt stays flat. Reply audio names its
parent at upload (`parentPostId` on `POST /audio/upload` and `/system/audio/upload`; the
pending-upload bind knows it already), because Antiphony fixes a blob's visibility at its first
upload; the BFF stores it in the root prompt's space and `createReplyOrchestrated` places the
reply there. Prompts from before this get their space lazily, on their first reply. Two
deliberate fallbacks to a flat reply, both logged: when the space can't be had (Antiphony
without a playback secret answers 503), and when a spaced create is refused with audio uploaded
flat (a client from before this change). Antiphony refuses spaced audio on a flat post, so the
fallback never publishes private audio. Reply playback URLs are signed and expiring and are
never stored. Not built: org DIDs, per-prompt reply access and Request access, the consent line.
The exact `@antiphony/shared` pin moved to 0.9.0 with it (API contract 0.9.x), the first
release exporting the space shapes; Vox Pop re-exports them from `packages/shared/types/spaces.ts`.

Phases 5 and 6 need Antiphony first: a reply placed in a space when its prompt isn't, writes
under an authority other than Vox Pop's pinned DID, org DID minting, and `checkUserAccess`.
They are sealed into URIs, so they land before the first prompt or reply anyone commits to
keeping.

## 10. Open questions

1. **Shared-note concurrency.** Org-shared `notes` is multi-author last-write-wins. Show
   `updatedBy` and accept it, or move to attributed entries if a team actually collides.
2. **Departure.** A leaving member's contribution stays in `memberCounts`, and their org-scoped
   notes stay with the org (they were written to it). Confirm.
3. **Billing.** Org creation is ungated (`organizations.create` in
   [`docs/features.yaml`](../docs/features.yaml) is `planned`). Orgs written before 2026-08-13
   still carry `tier: 'business'` and need the backfill in
   [`docs/tech-debt.md`](../docs/tech-debt.md) § Org tier billing reconciliation. Whether
   claiming an org's DID is part of a paid tier is undecided.
4. **Identity merge across the org.** Person merge-maps are per-viewer; if two members merged
   the same phone ↔ uid pair differently, the org view has to pick one.
5. **Export.** An org leaving with its prompts and replies gets opaque reply ids. Whether Vox Pop
   also hands over the id map is a product and privacy decision.
6. **Can a replier hear their own reply** through Vox Pop? Possible under `managing-app`.
7. **The consent line** on the capture surface ("your reply goes to Acme's team") is required
   before any org opens its replies to members (§ 3), and isn't written yet.
8. **Moving to XRPC.** At Antiphony 1.0, Vox Pop moves from REST to a client generated from
   Antiphony's lexicons. The cross-repo open items, including these, are listed in Antiphony's
   [`xrpc-surface.md`](https://github.com/bbthorson/antiphony/blob/master/specs/xrpc-surface.md) §§ 6–7.

9. **Which group host runs org groups**, and whether a member's acceptance must come from their
   own PDS (most can't hold space records yet). Both are open in Antiphony's
   `audio-service-and-groups.md`.

## 11. Settings

Decided 2026-10-28.

- **Org settings are the org's, not a person's.** Creating an org, its members and invites,
  its profile, and its default reply access (§ 3) live in a settings surface that belongs to the
  org: reached from the org, gated on the role table in § 3, and keyed by the org rather than
  the viewer. They are not rows inside a person's `/settings`. Where exactly that surface sits
  (under the org switcher, or an `/orgs/{slug}/settings` route) is decided when it is built.
- **A person's settings only list memberships.** `/settings/organizations` shows which orgs the
  viewer belongs to and their role in each, and the hub lists it only to someone in at least one.
  It used to carry the management screens as "Soon" rows under a Creator Pro upsell, which sold a
  plan for screens that did not exist.
- **Invites go by AT Protocol identity, not email.** Vox Pop keeps no email for its users (sign-in
  is AT Protocol only), so an invite addressed to an email has nothing to match against at
  accept. `OrgInviteRecord.email` and `CreateOrgInviteRequestSchema` predate that; when the
  invite UI is built, invites address a handle or DID instead. The org's `billingEmail` is a
  different thing (an org contact for billing) and is unaffected.

