---
status: draft
last_validated: 2026-12-24
---

# Organizations

> **Status:** design, decided 2026-10-11 and revised seven times since (the log is § 12). The
> org *container* (CRUD, members, roles, invites, context switching) ships and works. **Phases 1–5
> are built (2026-12-15):** a member can post a prompt as the org, every member sees the org's
> prompts, hears their replies, and shares the org's audience, notes and tags, and the public org
> profile lists its prompts (§ 9). Reply access is the org's, like a Slack public channel: every
> member hears every org prompt's replies, and the inbox shows a member their own prompts and the
> ones they follow (§ 3, decided 2026-12-15). Org create/manage UI, AT-Proto invites, owner
> lifecycle, and IVR org disclosure shipped (#1207, #1208). **Phase 6 Milestone 1 shipped (#1209):**
> confidential group OAuth (`org.atgrp`) is live on `vox-pop-api` (`/api/v1/group-oauth/*`) with
> the Atmosphere Group card in `/orgs/[slug]/settings`. **Phase 6 Milestone 2 built:** migration
> `0033_org_group_remote_posts.sql` (`org_prompts` remote metadata, `org_remote_replies`,
> `org_group_write_queue`), group-host XRPC client (`apps/vox-pop-api/src/lib/atmosphere-groups/client.ts`),
> Antiphony remote-post push/read helpers (`antiphony-remote-posts.ts`), `remoteSpace` upload routing,
> durable reply queueing/drain, and remote reply deletion/erasure. **Linking a group is off**
> since 2026-12-24 (§ 5, "Linking is off").
> **TODO:** deploy a group host (e.g. `orgs.voxpop.audio` running `bluesky-social/group-host` on a
> VPS/Fly.io box with SQLite backups to R2, then set `ATPROTO_GROUP_HOST_URL`).
> **Where it stands (2026-12-15):** an org is an **atmospheric group** ([Atmosphere Groups](https://www.atmospheregroups.org/spec/), since 2026-12-02), and a
> group's host is its PDS, so once an org links a group its prompts and reply spaces live on the
> group host and reach Antiphony as **remote posts** (§ 5). Antiphony
> never calls Vox Pop to ask who may read a space; Vox Pop decides before it hands out a playback
> URL (§ 8). The **Spaces public beta went live 2026-12-01**; what it changes here is § 5, "Spaces
> public beta". What is unblocked and what is blocked: § 9.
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
  **Narrowed 2026-12-14:** a creator can now unlist a *personal* prompt (off their profile,
  still open by link): [`../docs/decisions/unlisted-prompts.md`](../docs/decisions/unlisted-prompts.md).
  Org prompts stay public, because they are public records on the group host.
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
| Membership verification (`POST /api/v1/users/switch-org`; unused by the dashboard, see below) | `apps/vox-pop-api/src/adapters/inbound/rest/users-actions.ts` |
| Org switcher in the dashboard (renders at 1+ orgs; sets `?org=`) | `OrgContextSwitcher.tsx`, `apps/web/src/components/features/dashboard/active-org.tsx` |
| Org prompt index, org people rollup, org notes and tags (migration `0023`) | `apps/vox-pop-api/src/adapters/outbound/postgres/org-content.ts` |
| Prompt create as an org (`orgId`), the org's prompt list, its audience and notes | `prompts.ts`, `organizations.ts`, `org-people.ts` in `apps/vox-pop-api/src/adapters/inbound/rest/` |
| A memberships list in personal settings, shown on both hubs (web and mobile) only to members | `/settings/organizations` (registered in `packages/shared/types/settings.ts`); see § 11 |
| Public org profile route + page | `GET /organizations/slug/{slug}/profile`, `OrgPublicProfile.tsx` |
| A reply space per prompt; every reply's audio uploaded into it and the reply created there | `apps/vox-pop-api/src/lib/reply-space.ts`, `apps/vox-pop-api/src/lib/reply-creation.ts` |

Roles are `owner` / `admin` / `member`; invites carry `admin` / `member` with a
`pending` / `accepted` / `expired` / `revoked` lifecycle.

**Phases 1–4 (built 2026-12-15).** Unless the org has linked a group (§ 5), an org prompt is an ordinary Antiphony post under Vox
Pop's DID, authored by the member who recorded it; what makes it the org's is its row in the
`org_prompts` index. Every org-scoped route is **path-scoped** (`/organizations/{orgId}/…`) and
membership-gated per request, and the dashboard's org context is the `?org=` URL parameter,
validated against the viewer's memberships. Not the session's `currentOrg` claim, as § 7 and § 8
first planned: `switch-org` never re-mints the session, so the claim does not follow a switch, and
a path parameter re-checked against membership rows on every request gives the same guarantee
(§ 8). What is still personal: the recorder's inbox (followers aside, § 3), the engagement rollup, phone numbers (left out of the org audience, since no one decided members
may see each other's repliers' numbers), and each member's display label for a person.

**Phase 5 (built 2026-12-15).** Every member hears every org prompt's replies, can follow one,
and is notified of a followed prompt's new replies; admins and owners manage any org prompt; the
org's `allowMemberUnlisting` setting gates unlisting; and the reply page says the org's team
hears the reply (§ 3). The access check is `apps/vox-pop-api/src/lib/reply-access.ts`; follows
and the setting are in `org-content.ts` (migration `0024`). The org create/manage UI is at
`/orgs/[slug]/settings` (#1208).

**Phase 6 (built, off).** With a linked group, prompts and replies go to the group's host and are
registered with Antiphony (§ 5). No new org can link one yet (§ 5, "Linking is off"). An org without
a group is as described above, and its prompts are still deleted when their recorder is erased (§ 3).
See [`docs/feature-gates.md`](../docs/feature-gates.md) for the gating side.

## 3. Access

### Role capabilities

| | `member` | `admin` | `owner` |
|---|---|---|---|
| See the org's people list + rollups | ✅ | ✅ | ✅ |
| Read/write org-scoped notes + tags | ✅ | ✅ | ✅ |
| See the org's prompt list | ✅ | ✅ | ✅ |
| Hear replies to a teammate's prompt | ✅ | ✅ | ✅ |
| Follow a teammate's prompt | ✅ | ✅ | ✅ |
| Create a prompt from the org account | ✅ | ✅ | ✅ |
| Archive, re-activate, list or unlist an org prompt | their own | any | any |
| Allow members to unlist org prompts | ❌ | ✅ | ✅ |
| Invite / remove members, change roles | ❌ | ✅ | ✅ |
| Edit the org profile | ❌ | ✅ | ✅ |
| Delete the org, transfer ownership | ❌ | ❌ | ✅ |

Every row is implemented and enforced today (2026-12-15).

### Shared audience

Members see the same **people**: identity, contact history, how many times someone replied,
who on the team they replied to, and shared notes and tags. The value is "our org has talked to
this person eleven times across four shows", which is a join over rollups, not over audio.

**Notes and tags are org-shared when written in org context.** Personal context keeps writing
personal notes; the two don't merge.

### Who hears replies

*Decided 2026-12-15, replacing the per-prompt model decided 2026-10-11 (private to the author by
default, open by choice, Request access for the rest; § 12 has it).* An org prompt is like a
Slack **public channel**: anyone in the workspace can find it, join it and read its history, and
your sidebar shows only what you joined. Seeing and hearing are the org's; the inbox is yours.

- **Every member hears every org prompt's replies.** Hearing is membership in the prompt's org,
  checked on every request, the same check the org's prompt list makes (§ 8). There is no
  per-prompt setting, no org default and no Request access.
- **The inbox is a filter, not a permission.** The *Inbox* tab is replies to your own prompts.
  In an org's dashboard the *Prompts* tab shows **Mine and followed** by default and **All org
  prompts** one click away; any prompt in either view opens its replies.
- **Follow** (Slack's *join*). Any member can follow a teammate's org prompt: it appears under
  *Mine and followed*, and its new replies notify the follower as they notify the prompter. The
  prompter needs no follow. Followed prompts' replies do not join the *Inbox* tab yet: the inbox
  is Antiphony's root-author list, and merging a second source into its cursor is a later change.
- **What a teammate hears is the reply, not the prompter's workspace.** The audio, the
  transcript and the replier's public profile. The prompter's own layer stays the prompter's:
  their notes, read state, inbox status and AI scores, and a handle-less replier's contact
  details. What the team shares about a person is the org's notes and tags (§ 3, "Shared
  audience").
- **Leaving ends hearing at once.** Membership is re-checked on every read, so a removed member's
  next request is refused. What they already played is not recalled.
- **Restricted prompts are not built.** An agency that keeps clients apart uses one org per
  client. If they come back, it is as Slack's private channels: an exception an admin setting
  allows, never the default, and on a group host a reply-space policy of its own (possible,
  because there is one space per prompt; § 5).
- **No guests.** Access to a prompt's replies never extends outside the org. The only
  outsiders are repliers, and they never see a prompt's replies or metadata.
- **The capture surface says the org hears the reply.** Every org prompt's reply page says
  "Your reply goes to Acme's team." (built 2026-12-15, open question 7). Personal prompts are
  unaffected. **Gap:** the phone line says nothing of the kind. A caller who reaches an org
  prompt's recorder through voicemail routing is not told that the recorder's team hears the
  reply; the IVR greeting is the recorder's own recording. Closing it needs a spoken line the
  telephony adapter plays before the beep, decided with the IVR work.

### Who controls an org prompt

*Decided 2026-12-15.* **The org owns it.**

- The member who recorded it manages it like a personal prompt. The org's admins and owners can
  archive, re-activate, list and unlist any org prompt. Built.
- **Departure:** the prompt and its replies stay with the org, and the leaver loses access to
  them (above). Their contribution to `memberCounts` stays (open question 2).
- **Account erasure removes the recorder's name, not the org's prompt.** *True only for a prompt on
  a group host.* Any other org prompt is a post its recorder authored under Vox Pop's DID, and
  erasing an account deletes every post it authored on Antiphony, org prompts included. The group
  authors the ones on its host, and erasure leaves those alone (§ 5). For the rest this is a known gap.

### Unlisting org prompts

*Decided 2026-12-15.* **An org setting, off by default:** `allowMemberUnlisting`, changed by the
org's owners and admins (`PATCH /organizations/{orgId}/settings`). While it is off, nobody can
unlist an org prompt: `orgId` with `visibility: 'unlisted'` on create is a 400, and so is
`PATCH /prompts/{postId}/visibility` to `unlisted`. While it is on, the recorder can unlist their
own org prompt and an admin any. Listing is never refused, and turning the setting off relists
nothing. An unlisted org prompt is left off the org's public profile only; every member still
sees it in the org's prompt list. Built 2026-12-15.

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
- **Follows:** `(orgId, postId, uid)`, a member following an org prompt (§ 3). Dropped with the
  prompt's index row; a follow by someone no longer a member is ignored, not deleted.
- **Org settings:** per org, `allowMemberUnlisting` (§ 3, "Unlisting org prompts"). A table of its
  own rather than a column on `organizations`, so the org record and its codecs keep their shape.
  *Superseded 2026-12-15:* per-prompt reply access and Request access approvals, which are not
  built (§ 3).
- **Org identity:** `organization_groups`, the linked group's DID, host and session status (§ 5).
- **Content on a group host** (migrations `0033`, `0035`): the prompt's group DID, URI, CID and
  reply space on `org_prompts`; `org_remote_replies`, one row per reply with its URI and the
  replier's uid; and `org_group_write_queue`, replies and removals the host hasn't taken yet.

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
  *Revised 2026-11-02:* the group host also holds the org's records, not Antiphony; see
  "Where org records live" below.
  *Decided 2026-11-11:* prototype and test on **opensocial.fyi**; no self-hosting yet. Whoever
  creates a group's DID **keeps its rotation key**, so the group can move hosts later.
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

Decided 2026-11-01. An org is an atmospheric group: a DID that no member owns, with permissioned
spaces under it. The team then isn't locked into Vox Pop: the same group, members and roles work
in any other atproto app that supports groups. *Updated 2026-12-02:* the standard is now
**[Atmosphere Groups](https://www.atmospheregroups.org/spec/)** (`org.atgrp.*`, beta, built on
Spaces, governed toward the Atmosphere Co-op), which the Spaces beta launch post links. It
supersedes the opensocial.group proposal this section was written from. opensocial.fyi is its
reference host but publishes its own `fyi.opensocial.*` lexicons, which "differ in places", so
check which names a host serves before calling it. Bluesky publishes an open-source host,
[group-host](https://github.com/bluesky-social/group-host), which also runs locally with its own
PDS, PLC directory and test accounts.

| Org piece | In Atmosphere Groups |
| :--- | :--- |
| Public org profile (`OrgPublicProfile.tsx`) | `org.atgrp.about` (and `config`) in the **meta** space (`org.atgrp.meta/self`), public if the group makes it so |
| Roles `owner` / `admin` / `member` (§ 3) | `org.atgrp.role` records in the **members** space (`org.atgrp.members/self`): flat RBAC, a member's access is the union of their roles, and each role's `canAssign` lists the roles it may grant or revoke. Hosts create `admin` (every permission, `canAssign: *`) and `member` by default. Our `owner` maps to the spec's `admin`; our `admin` needs a role of its own whose `canAssign` leaves out the owner role, which is a mapping to settle when built |
| An invite by handle or DID, and accepting it (§ 11) | an `org.atgrp.invite` written into the invitee's own `org.atgrp.inbox` space; then the group's `org.atgrp.membership` (authored by the group, keyed by member DID) and the member's `org.atgrp.confirmation`, written from **their own PDS** into the members space. Confirmation gates roster listing, not access |
| Admins editing the profile or managing members | an app holds an **OAuth session for the group account**, issued by the group host after the person signs in with their own account; the host limits it to what that person's roles allow (§ 5, "Where org records live") |
| Creating the org's group | the app starts the group host's OAuth flow with `prompt=create`; the host creates the DID, handle, meta and members spaces and the creator's `admin` membership |

- **The members space becomes the source of truth for membership.** The Postgres org tables and
  `UserRecord.orgMemberships` become an index built from it, so another app's view of the team
  can't drift from Vox Pop's.
- **Reply access maps onto the group's roles** (*2026-12-15*, replacing "Reply access stays
  Vox Pop's"). Flat roles couldn't say "private to the author" or "people the author approved",
  which is why the rule used to live only in Vox Pop with the host's reply spaces readable by no
  role. Org-wide access (§ 3) is exactly what flat RBAC says well: a reply space's policy grants
  `read` to the `member` role, and what Vox Pop enforces matches what the host enforces. See
  "Reply spaces" below.
- **Not in the group:** the people database, notes, tags, rollups and billing. They're about
  phone-number people and covered by Vox Pop's privacy promises, so they stay in Postgres. A group
  space would expose them to every app the group uses.
- **"Antiphony never learns what an org is" (§ 1) still holds.** The group host learns members
  and roles. Antiphony, now an audio service, sees an authority DID and the spaces it's allowed
  to read.

### Where org records live (finding, 2026-11-02)

**An opensocial group's host is its PDS.** Grain's public code
([grainsocial/grain](https://github.com/grainsocial/grain): `server/helpers/groupHost.ts`,
`server/xrpc/createGroup.ts`, `hatk.config.ts`) shows the group's DID document naming the group
host as its `#atproto_pds` service, and that host serving every one of the group's spaces. A DID
document names one PDS, so the records under a group's DID live on its group host and nowhere
else.

That breaks two earlier assumptions: this spec's "Reply spaces" below (an org's spaces under the
org's authority, held by Antiphony) and the `did:plc` bullet above, and Antiphony's
[`cross-repo-design.md`](https://github.com/bbthorson/antiphony/blob/master/specs/cross-repo-design.md)
§ 3.3, which has Antiphony holding records under an org's DID. Antiphony can hold records only
under a DID whose document names it (the same rule that keeps personal prompts under Vox Pop's DID).

**The intended end state:**

- The org's records (its prompts, its reply spaces, the meta and members spaces) live in the
  org's repo on its group host.
- Vox Pop writes replies there **as the org**, with an **OAuth session for the org's account**
  (not a key Vox Pop holds). *Corrected 2026-12-01:* this used to say "an admin's delegated
  credential". The Spaces protocol has no delegated write credential: its space credentials
  (`authorizeSpaceSync`) grant read and sync only, and `com.atproto.space.createRecord` /
  `applyWrites` / `createSpace` accept OAuth only (field guide, ch. 6 and 9). Because every
  reply's author is the org's DID, the session must be the org's own, with roughly
  `space:audio.voxpop.space.replies?action=create&action=delete&manage=create&manage=delete`
  (`authority` defaults to `self`).
  *Answered 2026-12-02 by Atmosphere Groups § 6, "Writing as the Group Account":* the group host
  is the OAuth authorization server for the group account. Vox Pop starts an ordinary atproto
  OAuth flow **for the group account**; the host signs the person in through their own PDS
  (authentication only), checks their roles, asks them to consent, and hands Vox Pop a group
  account session. Vox Pop uses a **shared application session**: an admin authorizes it once
  and Vox Pop uses it on behalf of every member, and the spec puts checking each member's
  permissions before using it on Vox Pop, which § 8 does anyway. Three consequences to build for:
  - **The session follows the admin who authorized it.** The host checks every request against
    that person's *current* roles, so if they lose `admin` or leave the org, Vox Pop's writes
    narrow or stop. Record who authorized it (the host returns it as `member` beside the
    tokens), surface a broken session to the org's admins, and offer re-authorization. Replies
    must not fail silently in the meantime: queue them. *Run 2026-12-02 ([spike](../docs/atmosphere-groups-spike-2026-12.md)):* demotion
    makes the next write `403 Forbidden` while a refresh **still succeeds** with the old scope,
    so detect it on write, not on refresh; removal makes the token `401 invalid_token`. A grant
    left unrefreshed lapses after 14 days for a public client and 90 for a confidential one, so
    Vox Pop registers as a confidential client.
  - **Sessions don't migrate.** If the group moves hosts, an admin authorizes again.
  - **The group's DID is created by the host** (`prompt=create`, or `provisionGroup` where the
    host lists Vox Pop's client in `PROVISIONING_CLIENTS`, which the spike ran: one call makes
    the group and signs Vox Pop in). On group-host the host's rotation key is always on the DID,
    and the org's stewards add up to four **recovery keys** that outrank it, enough to take the
    group to another host without the host's help. So custody means the org's owner (or Vox
    Pop for them) holds a recovery key (§ 10, question 9).
  - **Joining takes a request.** A membership admits only someone who asked to join
    (`org.atgrp.requestJoin`) or was invited; writing one for anyone else fails
    `JoinRequestNotFound`.
- Antiphony processes the audio as a **service**: transcription, denoise, trim, waveform,
  renditions, without being the org's PDS.

**What that waited on, and where it stands (2026-11-11).** This section used to say the
audio-service mode had only its phase A (public records in another repo) and that a private
reply space on a group host was out of reach. That was wrong when written: phases B and C
shipped on 2026-11-02 (Antiphony contract 0.10.5 and 0.10.6) and are in `@antiphony/shared`
0.13.0 (the pin is now 0.14.1). The mode is described in Antiphony's
[`audio-service-mode.md`](https://github.com/bbthorson/antiphony/blob/master/specs/audio-service-mode.md);
how Vox Pop uses it is "Remote posts" below. The group host is chosen for the prototype
(opensocial.fyi). It also said a group DID could be registered with Antiphony: it can't.
Antiphony's DID registry and the `authority` field on its hosted posts accept only DIDs whose
documents name Antiphony, so neither serves an org group. No prompt has been posted under an
org's DID yet, so nothing is sealed into an `at://` URI that would have to move.

### Remote posts (2026-11-11)

A **remote post** is a `dev.antiphony.audio.post` that lives in someone else's repo and that
Antiphony processes and serves without holding the record. Org content is remote posts; this
section is taken from Antiphony's description of what is deployed (contract 0.10.8). It is built
here, and has only run against fakes ("Linking is off" below).

**A public org prompt** (`at://{orgDid}/dev.antiphony.audio.post/{rkey}`):

1. Write the record and its blob to the org's repo on the group host.
2. Register it with Antiphony by `{ uri, cid }`, and never `record`, which it refuses for a
   public record. Antiphony fetches the record and blob itself and verifies both.

**A reply in the prompt's private space, by push** (the path Vox Pop starts with):

1. Write the record and blob to the group host.
2. Upload the same bytes to Antiphony's audio upload with the form field `remoteSpace` set to
   the space's URI, and without `spaceType` / `skey`. No space is created on Antiphony: the
   reply-space `PUT` is for spaces Antiphony holds, which means personal prompts only.
3. Register with `{ uri, cid, record }`, where `record` is the body exactly as written and must
   hash to `cid`. The view comes back `verified: "pushed"`, `deletionCheck: "tenant"`.

**Vox Pop must unregister a pushed reply when it is deleted.** Antiphony can't see into the
space, so that call is its only signal. The same goes for erasing a person: Antiphony's author
erase doesn't touch remote posts, so each URI is unregistered by Vox Pop.

**Linking is off (2026-12-24).** No org can link or create a group unless the BFF has
`ATPROTO_GROUP_LINKING=enabled`. A group that is already linked keeps working and can be
re-authorized or disconnected. An audit found that the first version of the write path could not
have worked: it never uploaded the audio to the host, sent `type` for `spaceType`, and sent
Antiphony a `record` it refuses. Its tests had passed against fakes that accept anything. The code
is fixed and now tested against a fake that enforces the released lexicons
(`apps/vox-pop-api/src/testing/fake-group-host.ts`), but it has still never run against a real
`group-host`. Before turning linking on:

1. Run a `group-host` and post a prompt, a reply and a deletion through it. Confirm that Antiphony
   returns a reply's audio by CID between its upload and its registration
   (`apps/vox-pop-api/src/lib/atmosphere-groups/record-audio.ts` relies on it).
2. Set its `BLOB_UPLOAD_LIMIT` to at least 25 MB, the most a reply's audio can be.
3. Put only hosts that hold groups in `ATPROTO_GROUP_HOST_ALLOWLIST`. That list is how a group is
   told from a person's account at linking.
4. Build the account-status check before org playback ("Account status", below), which is still
   missing.
5. Decide open question 11: deleting an org prompt also deletes replies its listeners kept.

**How writes reach the host.** A reply the host or Antiphony can't take now waits in
`org_group_write_queue`, and so does the removal of a deleted reply. The queue is worked right
after a re-authorization and once an hour (`apps/vox-pop-api/src/lib/atmosphere-groups/queue.ts`).

**Taking content off the host** (`apps/vox-pop-api/src/lib/org-group-teardown.ts`):

- **Deleting an org** deletes its reply spaces and unregisters its audio first, and is refused if
  that fails. Its prompts stay public in the group's repo, unless the owner asks for them to go too.
- **Deleting one prompt** (`DELETE /organizations/{orgId}/prompts/{postId}`) removes it and its
  replies. Only prompts on a group host can be deleted; every other prompt is archived. The
  dashboard has no button for it yet.
- **Disconnecting** is refused while the queue holds anything, because it can only be worked while
  the group is linked. The owner can insist. Replies already on the host stay there, and Vox Pop
  can't delete them any more.

**A session is broken only when the host refuses it.** `restore` answers null for a refusal and for
a network failure alike, so whether the session is still stored decides which it was.

**Delegation, later.** Instead of `record`, pass a single-use `delegationToken` minted from a
member's PDS, and Antiphony reads the record and blob itself. It needs a member with a
spaces-capable PDS and a role that can read the space, which an SMS replier doesn't have, and it
was verified against the reference PDS only. Push avoids depending on how opensocial.fyi issues
space credentials.

**What a remote post doesn't have.** Its view carries `uri`, `cid`, `kind`, `authorDid`, the
record, the embed (URL, transcript, processing, as for a hosted post) and no `authorId` or
viewer state. So reply attribution (Vox Pop's opaque ids, the phone map, linked DIDs) is Vox
Pop's own data keyed by the post's URI. Antiphony's hosted post list doesn't include remote
posts, hosted and remote posts don't appear in each other's threads, and there is no "replies
addressed to this author" query for remote posts: list by `space` (one prompt's replies) or by
`repo` (the org).

**New calls go over XRPC** (`dev.antiphony.audio.registerPost`, `getRemotePosts`,
`listRemotePosts`, `getRemoteThread`, `unregisterPost` and the rest), decided 2026-11-11.
Existing REST calls stay until Antiphony 1.0.

**Unaffected:** personal prompts, under Vox Pop's own DID with their reply spaces in Antiphony.
They are built and stay as they are.

The opensocial proposal ([tangled.org/opensocial.group/proposal](https://tangled.org/opensocial.group/proposal))
was unreachable when this was written. Its details here come from Grain's implementation and are
unverified against the proposal.

### Reply spaces

> **Personal prompts: built.** **Org prompts: built 2026-12-20, reworked
> 2026-12-24 and switched off** ("Linking is
> off", above). For an org with a linked group, `{authority}` below is the org's DID and the space lives on its group
> host, not in Antiphony; its replies reach Antiphony as remote posts (above).

Each prompt's replies live in an atproto space for that prompt, owned by the prompt's
authority, so the org keeps its replies as well as its prompts:

```
prompt:       at://{authority}/dev.antiphony.audio.post/{promptRkey}           (public)
reply space:  at:space/{authority}/audio.voxpop.space.replies/{promptRkey}
reply:        at:space/{authority}/audio.voxpop.space.replies/{promptRkey}/{authority}/dev.antiphony.audio.post/{rkey}
```

- **One space per prompt**, never per org: nothing that can change, such as which org a prompt
  belongs to, is sealed into reply URIs.
- **Private prompts use a different space type.** A personal prompt addressed to one person
  ([decision](../docs/decisions/private-prompts.md)) lives with its reply in one
  `audio.voxpop.space.private` space, so the prompt itself is not public and its URI says so.
  Org prompts have no private kind.
- **The author segment is the authority's DID**, never the replier's. A replier verified by SMS
  has no DID; one whose phone matches a user with a linked DID gets it in the `authorDid` facet,
  correctable later. *2026-11-01:* this follows the cross-app rule that the publisher keeps what
  outsiders send. A replier is answering a publisher, not joining the org, so the reply is the
  org's (or Vox Pop's), however the replier signed in.
- **Repliers may sign in with AT Protocol** as well as by SMS code (decided 2026-11-01, built
  2026-11-02: [`auth-architecture.md`](auth-architecture.md) § Replier AT Protocol sign-in).
  It fills `authorDid` and changes nothing about who keeps the reply. No phone is asked for,
  and unverified replies stay disallowed. It is also a natural way to let
  a replier hear their own reply (open question 6). Whether unverified replies are allowed is a
  separate screening question. Vox Pop keeps the map from reply ids to phone numbers and DIDs, so an org's
  replies carry opaque ids if they ever leave.
- **Vox Pop decides who hears a reply.** The spaces Antiphony holds are created with both
  policies `managing-app`, and Antiphony stores a space's policies and `managingAppEndpoint`
  without enforcing or calling them (corrected 2026-11-11: this used to say "Antiphony asks Vox
  Pop"). Vox Pop answers from § 3 before it hands out a signed playback URL: the prompt's
  author, org members when the prompt's replies are open, and people the author approved.
- **The NSID root is `audio.voxpop`**, the reverse of `voxpop.audio`. It replaces the legacy
  `com.voxpop` root, which names a domain Vox Pop doesn't control.
- Spaces are access control, not encryption: Antiphony can read replies, as it can today.
- **The policy an org reply space gets** (`buildReplySpacePolicy` in
  `apps/vox-pop-api/src/lib/atmosphere-groups/dialect.ts`): every member reads, and only a session
  approved by an `admin` writes. Both roles exist on every host, so Vox Pop creates none.

  ```json
  { "$type": "org.atgrp.policy", "unlisted": true, "publicRead": false,
    "grants": [{ "role": "admin", "read": true, "write": false,
                 "permissions": ["space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post&action=create&action=update&action=delete"] },
               { "role": "member", "read": true, "write": false }] }
  ```

  What this accepts: a space credential names no user, so any app the group uses can play the
  org's replies, and a member who leaves keeps what they synced. Both fit "the org owns it".
- *The next three points were superseded 2026-12-15 by org-wide reply access (§ 3) and the policy
  above; kept for the reasoning.*
- **No member reads a reply space on the host** (decided 2026-12-01). On a group host, an org
  reply space grants read to no role: never the org's members, never `publicRead`. Three
  protocol facts force it (field guide, ch. 1, 6 and 8): read is all-or-nothing per space, a
  space credential names no user, and removing a member doesn't recall what they already
  synced. Granting members read would let any app the group uses play every reply, so "private
  to the author", per-prompt access and Request access (§ 3) would hold only inside Vox Pop.
  Those rules live in Vox Pop's access check (§ 8) and nowhere else. Vox Pop reads and writes
  through the group account session, and the group account is implicitly a member with every
  permission. *Updated 2026-12-02:* group spaces take the group's own policy,
  `org.atgrp.policy`, not the baseline `memberspace` one. `org.atgrp.policy` has **no
  `allowedApps`**, so the backstop proposed on 2026-12-01 doesn't exist on a group host.
  *Corrected by the [spike](../docs/atmosphere-groups-spike-2026-12.md):* the group account is **not** free to write a space whose policy is
  empty. Acting as the group in a space takes a `permissions` grant there to a role the
  approving member holds; with `grants: []` even an admin-approved session is refused. So a
  reply space is created with:

  ```json
  { "$type": "org.atgrp.policy", "unlisted": true, "publicRead": false,
    "grants": [{ "role": "admin", "read": false, "write": false,
                 "permissions": ["space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post&action=create&action=update&action=delete"] },
               { "role": "replies-reader", "read": true, "write": false }] }
  ```

  `admin` because that's the role that approves Vox Pop; an org that splits it must name the
  approving role instead. `unlisted` keeps one index entry per prompt out of the members space
  (checked). Nobody reads until someone holds `replies-reader`: not members, not admins, not
  Vox Pop's own session, which can't buy a delegation token for it. Vox Pop never needs to:
  attribution is in Postgres and playback in Antiphony. `replies-reader` is the org's way back
  to its own replies (open question 13, decided): no one holds it by default, an admin assigns
  it, and the assignment shows on the roster to every member.
  **The role must exist before the space.** `createSpace` refuses a policy naming a role the
  group doesn't have ("the group has no role replies-reader"). Vox Pop writes the role, with
  no permissions and no `canAssign`, when it first connects to an org, and checks for it before
  each `createSpace`; that write needs `space:org.atgrp.members?collection=org.atgrp.role` in
  Vox Pop's scope. If the role is missing and can't be written, queue the reply rather than
  create a space without it, since nobody can add `read` to a space afterwards.
- **The limit: the org's admins can read every reply, by moving the group.** The spec lets a
  role hold group-wide permissions, and the default `admin` holds every one and
  `canAssign: *`. *Narrowed by the [spike](../docs/atmosphere-groups-spike-2026-12.md):* on group-host that isn't enough to read. Reading is
  the policy's `read` and nothing else, and `updateSpace` lets a caller give only access they
  already hold there ("you do not read this space, to let others"), so no admin opens a reply
  space through any app. What remains: an admin with `group.configure` can move the group to a
  host where they may start groups, and the destination pulls every space repo. Other hosts may
  check less. *Accepted 2026-12-02* (open question 12): § 3 and the capture-surface line say so,
  and org reply spaces stay on the group host.
- **The org reads its replies back through `replies-reader`** (open question 13, decided
  2026-12-02). Without a reading role in the policy at creation, nobody could ever read a reply
  space: nobody can grant `read` they don't hold. *Run:* an admin couldn't read, assigned
  themselves the role with `atgrp member assign`, then could; a plain member couldn't assign it
  to themselves.
- **Deleting an org reply space deletes its replies.** A protocol host's
  `com.atproto.space.deleteSpace` doesn't require an empty space, unlike Antiphony's
  `409 SPACE_NOT_EMPTY` that `deleteReplySpace` relies on for personal prompts, and it deletes
  the authority's own records, which is every reply here. So for an org prompt, erasing the
  prompt also erases a listener's kept reply (decision 2). As built, deleting an org or one of its
  prompts does exactly that, with no check; open question 11. *Run 2026-12-02:* on group-host the replies are gone for good;
  recreating the same type and skey brings back only the policy record.

### Spaces public beta (checked 2026-11-14, re-checked 2026-11-22 and 2026-12-01)

The Spaces public beta **went live 2026-12-01**
([launch post](https://atproto.com/blog/the-spaces-public-beta-is-now-live); the earlier
[announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta); Antiphony's
side is [antiphony#252](https://github.com/bbthorson/antiphony/pull/252) and its
`specs/spaces-beta-readiness.md`). What the launch post settles:

- **Where it runs.** Bluesky's PDS fleet, Self Hosted Social, Eurosky, Blacksky, Northsky and
  others, and the reference PDS ships with it built in: over 1,300 PDS hosts within a day.
  Most AT Protocol accounts, repliers who sign in with one included, now sit on a
  spaces-capable PDS. opensocial.fyi isn't named; it still needs the live check (below, and
  Antiphony's readiness step 7).
- **The SDK** is `@atproto/lex` plus `@atproto/lex-space` (`SpaceClient` for creating and
  writing spaces, `SpaceReader` for syncing, `delegationTokenProviderFor`), and indigo for Go.
  The post gives no versions; check npm for a stable tag before pinning.
- **Membership is binary**: an account is in a space or not, and finer permissions are the
  app's. That is the protocol saying what § 8 already assumes.
- **No relay or firehose for space data.** Account changes (deactivation, deletion) still come
  from the public firehose or Jetstream.
- **Expect churn.** The post calls the beta "a brand new protocol" with rough edges still to
  find, and the atproto.com spec page defers to the
  [spaces proposal](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data)
  until it's written up. Nothing promises the beta names are final.

Checked against this repo:

| Concern | Vox Pop today | Action |
| :--- | :--- | :--- |
| Spaces SDK packages (`@atproto/*` alpha builds) | None. `apps/web` signs in with `@bbthorson/atproto-cf-auth` on the stable `@atproto/oauth-client`, which isn't a Spaces package | None |
| OAuth scopes | `atproto` only, for creators and repliers | None now; see "When this is built" below |
| `audio.voxpop.space.replies` lexicon | Not published or vendored: a constant in `packages/shared/nsid.ts` | None. Publish it when a member's PDS has to grant a scope for it (below) |
| Personal reply spaces | Antiphony's `PUT` / `DELETE /api/v1/spaces`, both policies `managing-app` | None: those policy names are Antiphony's own and never reach another host. Antiphony's REST contract is unchanged (0.10.9) |
| Org reply spaces, remote posts, delegation, rechecks | Reply spaces and pushed remote posts are built, and off ("Linking is off"). `remote.gone` is handled; `remote.changed` and `remote.recheck_requested` are logged, since we push and don't delegate | None |
| Managing-app endpoint | None served, none planned (§ 8) | None |
| Alpha PDS (`pds-spaces-alpha`, `spaces-alpha.host.bsky.network`) | Not used | None |
| Space URIs | The BFF builds and parses them only in `apps/vox-pop-api/src/lib/space-uri.ts`. `org_prompts`, `org_remote_replies` and queued removals store them for content on a group host; nothing else does | If the format changes, change that file and migrate those rows |
| Clients holding URIs | apps/mobile's `inbox_cache` keys replies by post id and keeps a URI only for prompts, which are public. `PromptRecord.atprotoUri` (`at://` regex) is filled only for prompts | None |
| Remote-post registration (delegation or push) | Push is built; delegation isn't | If delegation is built, fall back to push on `422 REMOTE_RECORD_INVALID` (below) |

**The space URI format is `at:space/` (decided 2026-11-24).** The Spaces alpha of 2026-11-24
moved space URIs to `at:space/<authority>/<type>/<skey>/<author>/<collection>/<rkey>` from
`at://<authority>/space/…` ([announcement](https://discourse.atmosphere.community/t/atproto-spaces-alpha-updates/1129/20));
public URIs keep `at://`. Antiphony switched outright in contract 0.11.0 (`@antiphony/shared`
0.16.0), with no window that accepts both forms on input, and migrated what it stores. Replies
recorded before then keep the old form inside their records (it is sealed into their CIDs), and
Antiphony normalizes those as it reads them. For Vox Pop it meant raising the `@antiphony/shared`
pin to 0.16.0 and changing the builders in `space-uri.ts`, which only the dev stub uses.
Production code reads only the last segment, so nothing else changed. The format is settled, so
org replies may go in spaces.

**Deploy order.** Vox Pop with 0.16.0 deploys **before** Antiphony's contract 0.11.0. On 0.15.1,
the BFF's `StrongRefSchema` refuses an `at:space/` URI, so every reply created in a space would
fail once Antiphony answers in the new form.

**What opensocial.fyi accepts (checked 2026-11-14).** The opensocial.group proposal models
access as **flat RBAC**: each space has an `access` record granting roles scopes on it, "no
deny rules or caveats", and no managed-space or managing-app policy. The proposal still calls
itself "a peer of the simplespace implementation", which the 2026-11-12 alpha removed, and the
host's `describeServer` reports `spacesAlpha: true`. So it hasn't visibly been updated for the
beta, and Antiphony's readiness spec expects it may lag and plans a live check after
2026-12-01. This settles the plan: **flat roles on the host, the finer rule in Vox Pop's own
access check** (§ 8). Re-check before building phase 6. *2026-12-02:* Atmosphere Groups, the
standard that superseded the proposal, keeps flat RBAC (§ 5, "The org as a group").

Nothing found blocks the later move of org membership into the group's members space, with
Postgres as an index of it (§ 5, "The org as a group"; Antiphony's `audio-service-and-groups.md`
step 5). The proposal's flat roles hold `owner` / `admin` / `member` as they are. It waits on the
host moving to the beta protocol, not on anything in this repo.

**When this is built, use the beta names**, not the alpha ones:

- **Scopes.** A named space scope's parameter is `spaceType`, not `type`:
  `space?spaceType=audio.voxpop.space.replies&authority=*`. The positional form
  `space:audio.voxpop.space.replies?authority=*` is unchanged. A session that mints delegation
  tokens for Antiphony needs `read`, which covers the whole space, so only the identity Vox Pop
  writes as may hold it (rule above). Writing replies needs an OAuth session as the org (§ 5,
  "Where org records live"). *Corrected 2026-12-01:* a replier who signs in to hear their own
  reply needs **no space scope**. This used to say `read_self`, but `read_self` covers only the
  user's own repo, and a reply's author is the prompt's authority, so a replier has no record of
  their own in the space. Vox Pop's access check answers it instead (open question 6).
- **Publishing the space type.** *Downgraded 2026-12-02 by the [spike](../docs/atmosphere-groups-spike-2026-12.md):* the group host made reply
  spaces with type resolution switched off, so it isn't a phase 6 prerequisite. A member's PDS
  needs it to grant a `space:` scope, which Vox Pop never asks of a member. What follows is how
  to publish it when that changes. A space type is an NSID that resolves
  to a public `com.atproto.lexicon.schema` record whose main def is `"type": "space"` (field
  guide, ch. 3). Its `title` is what consent screens show, and its declared collections are
  what a bare `space:` scope covers, resolved when the scope is evaluated. The def also takes a
  `key`, the skey's format, as a record's does: a reply space's skey is the prompt's rkey, so
  `"key": "tid"`. The shape, after the launch guides' own example:

  ```json
  { "lexicon": 1, "id": "audio.voxpop.space.replies",
    "defs": { "main": { "type": "space", "key": "tid", "title": "Replies",
                        "collections": ["dev.antiphony.audio.post"] } } }
  ```

  Publish it at `at://{voxpop DID}/com.atproto.lexicon.schema/audio.voxpop.space.replies`, with
  a `_lexicon.space.voxpop.audio` DNS record pointing at that repo. The declaration is always public,
  so it must say nothing a reply space hides. The launch guides allow one way around
  publishing: a scope that lists `collection` explicitly doesn't need the type resolved. Don't
  rely on it, because consent screens still want the `title`. Personal reply spaces don't need
  any of this: Antiphony holds them and never resolves the type.
- **Spaces on a protocol host** take one policy: `com.atproto.personalspace.policy`,
  `com.atproto.memberspace.policy` (`publicRead`, `publicWrite`, `allowedApps` as URIs,
  `publishPolicy`, `publishMembers`) or `com.atproto.managedspace.policy` (`managingApp` as a
  `did#serviceId`, never a bare DID). Calls are `com.atproto.space.createSpace` / `updateSpace`
  / `deleteSpace` (outputs say `space`, not `uri`). Members are set with
  `com.atproto.memberspace.putMembers` / `removeMembers`, up to 100 per call.
- **Delegation.** `com.atproto.space.getDelegationToken` is unchanged. A token is single use and
  lives 60 s, so mint it right before the Antiphony call that spends it. Until a writer's PDS
  publishes an `#atproto_kem` key, a delegated registration answers `422 REMOTE_RECORD_INVALID`.
  Fall back to the pushed path for that case rather than failing.
- **Antiphony errors:** `403 REMOTE_DELEGATION_REFUSED` means the token was refused or spent,
  never that the space is gone. `404 REMOTE_RECORD_NOT_FOUND` means deleted, `503` means retry,
  and `422` is the case above. `remote.recheck_requested` is answered with
  `POST /api/v1/remote-posts/recheck` and `{ space, delegationToken }`.
- **Space reads and writes** from Vox Pop itself: use `@atproto/lex-space` (Antiphony moved
  onto it), the launch's official TypeScript SDK, over hand-written `authorizeSpaceSync` and
  RFC 9421 MAC code. Its `SpaceClient.createSpace` / `openSpace` cover phase 6's writes as the
  org; the SDK fetches and renews space credentials itself.
- **Account status.** Space sync doesn't carry it, and apps must not show a deactivated or
  taken-down account's space data. Before handing out a playback URL for an org reply, Vox Pop
  checks the org's account is active, from `#account` events on the public firehose or
  Jetstream or a status read. Not needed for personal prompts, whose authority is Vox Pop.

## 6. Write paths

### Prompt create

`POST /api/v1/prompts` accepts `orgId`:

1. If `orgId` is present, assert the author is a **member** (`getMemberRole`; this is
   membership, not ownership). Non-member → 403.
2. Look up the org's linked group. A group is linked or created by an owner or admin in the org's
   settings, not here. An org without one posts under Vox Pop's DID; one whose group session is
   broken is refused with a 503.
3. Create the post under the right authority, with the creator as the acting actor, then create
   its reply space. A personal prompt goes to Antiphony under Vox Pop's DID
   (`PUT /api/v1/spaces/audio.voxpop.space.replies/{promptRkey}`; built). An org prompt goes to
   the org's repo on its linked group's host, written with an OAuth session as the org (§ 5), then
   is registered with Antiphony as a remote post; its reply space is created on the group host, not
   on Antiphony.
4. Write the org → prompt index and reverse pointer.

If the index write fails after the post exists, fail the request and surface it: a prompt that
is real but invisible to its org is a silent wrong answer.

### Reply create

`createReplyOrchestrated` (`apps/vox-pop-api/src/lib/reply-creation.ts`) already resolves the
thread's root author and updates the personal rollup. For an org prompt it also does these:

1. Upload the reply's audio into the prompt's reply space, and create the reply there. For a
   prompt on a group host that is three steps (§ 5, "Remote posts"): write to the group host, upload the
   bytes to Antiphony with `remoteSpace`, register with the record. Record the replier against
   the reply's URI in Vox Pop's own data, since the remote post carries no `authorId`.
2. Point-read the reverse pointer. If the prompt belongs to an org, also increment the org
   people rollup, bumping `memberCounts[rootAuthorUid]`. Best-effort and off the response path,
   like the personal rollup: a dropped increment is a wrong count, not a lost reply.

**No backfill.** Rollups and indexes start empty and fill forward.

## 7. Read paths

- **`GET /organizations/{orgId}/prompts`:** membership gate, page the index by `createdAt`
  desc, hydrate the page's posts from Antiphony with `getPosts` (25 ids a call, batches in
  parallel; `getAntiphonyPosts`). Pagination is app-side. A post Antiphony leaves out is gone
  (deleted upstream, erased, or not ours): drop and prune the row. A failed read fails the page.
  Prompts on a group host are hydrated by URI with `getRemotePosts` (25 URIs a call; a URI that
  isn't registered is left out, not an error).
- **`GET /organizations/slug/{slug}/profile`:** the same index, live prompts only.
- **`GET /organizations/{orgId}/people`** (built as a path-scoped route, not as a claim-scoped
  `GET /api/v1/people`; see § 2): the org rollup, with `memberReplies` as the per-member
  breakdown. Notes and tags at `/organizations/{orgId}/people/{targetUid}/notes`.
- **Reply content** (audio URLs, transcripts, detail panels): the prompt's author, or a member
  of the prompt's org (§ 3). `GET /prompts/{postId}/replies`, `GET /replies/{postId}` and the
  download and media routes all ask `resolveReplyAccess`. A member who isn't the author gets
  the non-owner view: no private cluster, no contact details. Playback URLs come from Antiphony
  signed and expiring, because the reply is in a space.
- **`GET /organizations/{orgId}/prompts`** carries `following` per item, and
  `PUT`/`DELETE /organizations/{orgId}/prompts/{postId}/follow` set it.

## 8. Authorization

- **Org-scoped reads** (the prompt index, the org rollup, org enrichments): membership, re-checked
  against membership rows on every request. The org is named in the path (§ 2 says why not the
  session claim); the path only says which org is asked about, and the membership check decides.
  Removal is effective immediately, not at the next token refresh.
- **Reply content:** the prompt's author or a member of its org, answered by one function in
  the BFF (`resolveReplyAccess`, `apps/vox-pop-api/src/lib/reply-access.ts`), called before any
  signed playback URL or transcript leaves it. Writes to a reply's app state (notes, read state,
  inbox status) stay the author's. Antiphony does not call Vox Pop for
  this and is not planned to (corrected 2026-11-11: there is no `checkUserAccess` callback, so
  Vox Pop serves no Antiphony-facing access endpoint). opensocial.fyi offers flat roles only
  (§ 5, "Spaces public beta"), so no host calls Vox Pop either.
- **If Vox Pop ever becomes a managing app** for spaces on a protocol host, build it to the beta
  names: serve `GET /xrpc/com.atproto.managedspace.checkAccess?space=…&repo=…&clientId=…` →
  `{ "read": bool, "write": bool }`. With no `repo`, answer `read: true` only for a publicly
  readable space, which a reply space never is. The caller is the space's host. Verify its
  service auth with `lxm=com.atproto.managedspace.checkAccess` and the space authority's key.
  Publish the endpoint as a service entry in `infra/did-web/` and name it as `managingApp` by
  `did#serviceId`, leaving the `#atproto_space_host` and `#atproto` entries Antiphony relies on
  alone. Keep the answer cheap: the host turns an error or a reply slower than 10 s into
  `UpstreamFailure`.

## 9. Phasing

| Phase | What | Visible? |
|---|---|---|
| **1** | Write side: `orgId` on prompt create → index + reverse pointer; membership gate. **Built 2026-12-15** | No, but stops discarding the data |
| **2** | Org prompt reads: the org's prompt list and the public profile. **Built 2026-12-15** | Yes: orgs stop lying |
| **3** | Org people rollup on the reply path + org-scoped People tab. **Built 2026-12-15** | Yes: the actual feature |
| **4** | Org-scoped notes and tags. **Built 2026-12-15** | Yes: team CRM |
| **5** | Reply spaces for every prompt; org-wide reply access, follows and the org's unlisting setting; the capture-surface line. **Built 2026-12-15** (reply spaces for personal prompts 2026-10-11; the org's reply spaces are phase 6's) | Yes |
| **6** | Org DIDs: the group created at the first kept org post, prompts and reply spaces on the group host and registered with Antiphony as remote posts, org URLs and branding. **Prompts, reply spaces and remote posts built, and off** until a first run against a real group host (§ 5, "Linking is off"). A group is linked from the org's settings rather than created at the first post. Org URLs and branding not built | Not yet |
| — | Org create/manage UI, as the org's own settings (§ 11). **Built** (#1208) | Yes |

**Phase 5 as built (2026-10-11), personal prompts only.** Prompt create `PUT`s the prompt's
reply space with both policies `managing-app`; the prompt stays flat. Reply audio names its
parent at upload (`parentPostId` on `POST /audio/upload` and `/system/audio/upload`; the
pending-upload bind knows it already), because Antiphony fixes a blob's visibility at its first
upload; the BFF stores it in the root prompt's space and `createReplyOrchestrated` places the
reply there. Prompts from before this get their space lazily, on their first reply. Two
deliberate fallbacks to a flat reply, both logged: when the space can't be had (Antiphony
without a playback secret answers 503), and when a spaced create is refused with audio uploaded
flat (a client from before this change). Antiphony refuses spaced audio on a flat post, so the
fallback never publishes private audio. *Both fallbacks are gone:* a flat
upload is public for good, so the BFF now answers 502 instead
(`apps/vox-pop-api/src/lib/reply-space.ts`). Reply playback URLs are signed and expiring and are
never stored. Not built then: org DIDs, per-prompt reply access and Request access, the consent line.

**Phase 5 as built (2026-12-15), org prompts.** Org-wide reply access, follows, admin control of
org prompts, the unlisting setting and the capture-surface line, all in the BFF and Postgres
(migration `0024_org_follows_settings.sql`), per § 3 as decided that day. Per-prompt reply
access and Request access were dropped, not deferred. An org prompt's replies sit in a reply
space under Vox Pop's DID like a personal prompt's, unless the org has linked a group.
The exact `@antiphony/shared` pin moved to 0.9.0 with it (API contract 0.9.x), the first
release exporting the space shapes; Vox Pop re-exports them from `packages/shared/types/spaces.ts`.

Phases 5 and 6 need Antiphony first: a reply placed in a space when its prompt isn't, writes
under an authority other than Vox Pop's pinned DID, org DID minting, and `checkUserAccess`.
They are sealed into URIs, so they land before the first prompt or reply anyone commits to
keeping. *Revised 2026-11-02:* "writes under an authority other than Vox Pop's" and "org DID
minting" are no longer Antiphony's to provide; they are the group host's (§ 5, "Where org records
live"). *Revised 2026-11-11:* `checkUserAccess` is not coming from Antiphony at all (§ 8), and a
reply's placement in a space on a group host is the remote-post push path (§ 5), which is
deployed.

### Unblocked now vs. blocked (2026-11-02)

> Written before phase 6 was built. What is left is the "Linking is off" list (§ 5), membership
> from the members space, and org URLs. opensocial.fyi is no longer the plan (open question 9).

**Unblocked: none of these touch an org's DID or where its records live.**

- Phases 1–4: the org → prompt index and membership gate, org prompt reads, the org people
  rollup, org-scoped notes and tags. All app-tier Postgres. An org prompt is posted under Vox
  Pop's DID until phase 6, and the index points at it wherever it lives.
- The org create/manage UI and org settings (§ 11), with invites by handle or DID.
- The reply access check (§ 8). It is the BFF's own function; nothing calls it from outside.
  Built 2026-12-15, for org-wide access.
- The capture-surface consent line (open question 7). Built 2026-12-15.
- **AT Protocol sign-in for repliers** (§ 5, "Reply spaces"). It fills `authorDid` and doesn't
  move any record. Built 2026-11-02.

**No longer blocked on Antiphony (2026-11-11), not built here.** Everything Antiphony has to
provide for these is deployed; each still needs Vox Pop's side and a first run against
opensocial.fyi.

- Org DIDs and the group itself: creating it, the meta and members spaces, the members space as
  the source of truth for membership (§ 5, "The org as a group").
- Prompts and reply spaces under an org's authority, written with a handed-over session and
  registered with Antiphony as remote posts.
- Org URLs and branding that depend on the org's DID (phase 6).
- Vox Pop's OAuth client gaining what group sessions need: see
  [`docs/roadmap.md`](../docs/roadmap.md).

**Unknown until tried on a real opensocial host:**

- **Which names opensocial.fyi serves.** The spec's `org.atgrp.*`, or its own
  `fyi.opensocial.*`, which differ in places: method NSIDs, space types, record `$type`s and
  OAuth scopes. Build to `org.atgrp.*`, and keep any host-specific names behind one module, as
  `space-uri.ts` does for URIs.
- **Whether its group-account OAuth flow works as the spec says** (§ 5, "Where org records
  live"), including shared application sessions. *Was the largest phase 6 unknown until
  2026-12-02, when Atmosphere Groups § 6 specified the flow;* run the same day against
  `group-host` 0.9.0 locally ([spike](../docs/atmosphere-groups-spike-2026-12.md)): sign-in, writing as the group, demotion and removal all
  behave as designed. What remains is opensocial.fyi itself.
- How opensocial.fyi issues space credentials. Antiphony has had no conformance run against a
  real opensocial host; the push path is chosen because it doesn't depend on this.
- When the live host moves to the beta protocol.
- *Answered 2026-12-02:* a member's acceptance (`org.atgrp.confirmation`) is written from their
  own PDS into the group's members space, and gates roster listing, not access (Atmosphere
  Groups § 5). Since the beta, most members' PDSes can hold it.

## 10. Open questions

1. **Shared-note concurrency.** Org-shared `notes` is multi-author last-write-wins. Show
   `updatedBy` and accept it, or move to attributed entries if a team actually collides.
2. **Departure.** *Decided 2026-12-15:* a leaving member's contribution stays in
   `memberCounts`, their org-scoped notes stay with the org (they were written to it), and their
   org prompts and replies stay with the org (§ 3, "Who controls an org prompt").
3. **Billing.** *Decided 2026-12-22:* creating an org is free on every plan
   ([`open-core-placement.md`](./open-core-placement.md), decision 2); org plans charge for
   proprietary manager features instead. Orgs written before 2026-08-13
   still carry `tier: 'business'` and need the backfill in
   [`docs/tech-debt.md`](../docs/tech-debt.md) § Org tier billing reconciliation. The org's DID comes with
   creating it, so it is free too.
4. **Identity merge across the org.** Person merge-maps are per-viewer; if two members merged
   the same phone ↔ uid pair differently, the org view has to pick one.
5. **Export.** An org leaving with its prompts and replies gets opaque reply ids. Whether Vox Pop
   also hands over the id map is a product and privacy decision. On a group host every member
   reads the org's reply spaces (§ 5, "Reply spaces", 2026-12-15).
6. **Can a replier hear their own reply** through Vox Pop? Possible: Vox Pop decides access
   itself (§ 8).
7. **The consent line** on the capture surface ("your reply goes to Acme's team"). *Built
   2026-12-15:* every org prompt's reply page says it, because every org prompt's replies reach
   the whole org (§ 3).
8. **Moving to XRPC.** *Decided 2026-11-11:* every new Antiphony call goes over XRPC now
   (remote posts and stats to begin with); existing REST calls stay until Antiphony 1.0. Upload,
   spaces, DIDs, deletion and the hosted post list are REST only upstream, and there is no
   generated client yet, so the XRPC calls are plain `fetch` behind the existing client. The
   cross-repo open items are listed in Antiphony's
   [`xrpc-surface.md`](https://github.com/bbthorson/antiphony/blob/master/specs/xrpc-surface.md) §§ 6–7.

9. **Which group host runs org groups.** *TODO (2026-12-15, deferred):* host
   `orgs.voxpop.audio` running Bluesky's open-source `group-host` (Rust over SQLite) on a small
   always-on VPS or Fly.io machine with persistent disk, wildcard TLS (`*.orgs.voxpop.audio`),
   and automated SQLite backups to R2 (Litestream), then set `ATPROTO_GROUP_HOST_URL` in
   `apps/vox-pop-api/wrangler.jsonc` — or wait for a public `org.atgrp` host supporting
   `prompt=create`. (`opensocial.fyi` was checked 2026-12-15 and only advertises
   `prompt_values_supported: ["consent"]`, serves `fyi.opensocial.*`, and still reports
   `spacesAlpha: true`.) `group-host` cannot run on a plain Cloudflare Worker because it needs
   persistent SQLite + firehose WebSocket + PLC rotation keys. A group can migrate only to a host
   that implements `org.atgrp.policy`, and its OAuth sessions, join requests and moderation queue
   stay behind.
10. **Push or delegation.** Push first (decided 2026-11-11). Delegation removes the
    unregister-on-delete duty for records Antiphony can read itself, but needs a member with a
    spaces-capable PDS, so SMS replies stay on push either way. *2026-12-01:* the beta put most
    PDSes on spaces, but that doesn't open delegation to repliers. A delegation token needs
    `read` on the space, and only the identity Vox Pop writes as holds it (§ 5, "Reply
    spaces"), so the only possible delegator is the org's own session.
11. **Erasing an org prompt with kept replies.** A protocol `deleteSpace` takes the replies
    with it (§ 5, "Reply spaces"). Either refuse or defer org space deletion while a listener
    has kept a reply, matching decision 2 for personal prompts, or accept that erasing an org
    prompt erases its kept replies and say so where a listener keeps one. *Still open, 2026-12-24:*
    the code does the second without telling the listener. Decide before linking is turned on.
12. **Admins and private replies.** *Moot since 2026-12-15:* no org prompt is private to its
    author (§ 3). *Decided 2026-12-02: accepted.* On a group host the org's
    admins can read every reply space through another app (§ 5, "Reply spaces"). § 3's
    "private to the author" means private from the org's other members, and the
    capture-surface line (question 7) names the org's admins. The alternative, keeping org
    reply spaces in Antiphony under Vox Pop's DID, was rejected: the org would not hold its own
    replies, which is the point of making an org a group. *2026-12-02:* the spike narrowed the
    risk to moving the group (§ 5, "Reply spaces"); the decision and the disclosure stand.
13. **Can the org ever read its replies?** *Superseded 2026-12-15:* every member reads them, so
    the policy grants `read` to `member` and `replies-reader` is not needed (§ 5, "Reply
    spaces"). *Decided 2026-12-02: yes, through a reader role.*
    Every reply space's policy grants `read` to `replies-reader`, a role nobody holds by default.
    An admin who assigns it to themselves (or anyone) can read every reply: the risk question 12
    accepts, made a visible act on the roster instead of a host move. Rejected: leaving replies
    sealed, which would make the org's copy unreadable by the org. Verified in the spike (§ 5,
    "Reply spaces"), including that the role must exist before the first `createSpace`.

## 11. Settings

Decided 2026-10-28.

- **Org settings are the org's, not a person's.** Creating an org, its members and invites,
  its profile, and whether members may unlist org prompts (§ 3) live in a settings surface that belongs to the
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
  different thing (an org contact for billing) and is unaffected. Once orgs are groups (phase 6),
  an invite is an `org.atgrp.invite` written into the invitee's own `org.atgrp.inbox` space,
  which their app must have created (a `memberspace` policy with `publicWrite` and no members).
  A Vox Pop user who has never had one needs Vox Pop to create it, with a
  `space:org.atgrp.inbox?manage=create` scope.

## 12. Revision log

The status notes that used to head this spec, kept for the argument behind each change.

- **2026-11-01** (Antiphony's [`specs/audio-service-and-groups.md`](https://github.com/bbthorson/antiphony/blob/master/specs/audio-service-and-groups.md)):
  an org is an **atmospheric group**, so its identity, profile, members and roles follow the
  opensocial.group model (§ 5, "The org as a group"). Reply access, the CRM and billing stay Vox
  Pop's. Antiphony becomes an audio service, so it no longer mints the org's DID.
- **2026-11-02:** an opensocial group's host *is* its PDS, so Antiphony can't hold an org's
  prompts and reply spaces under the org's DID (§ 5, "Where org records live"). Org-owned prompts
  and reply spaces wait on Antiphony's audio-service mode and a group host. Personal prompts and
  their reply spaces are unaffected.
- **2026-11-11:** two things the 2026-11-02 text got wrong, and one decision. Antiphony's
  audio-service mode for space records is **shipped** (in `@antiphony/shared` 0.13.0), so an org
  prompt and its private replies can live on a group host and be processed by Antiphony as
  **remote posts** (§ 5, "Remote posts"). Antiphony will **never call Vox Pop** to ask who may
  read a space: there is no `checkUserAccess` callback (§ 8). And the group host is chosen for
  the prototype: **opensocial.fyi**.
- **2026-11-14:** the Spaces public beta (2026-12-01) checked against this spec (§ 5, "Spaces
  public beta"). Nothing Vox Pop runs needed a protocol change. opensocial.fyi's model is flat
  roles, answering the § 9 unknown. Space URIs in the BFF now go through one module, ahead of a
  possible format change.
- **2026-12-01:** reviewed against the atproto Spaces field guide (atproto.how, revised
  2026-11-26). Nothing that runs today changes. Five corrections to the phase 6 plan: writing as
  the org takes an OAuth session for the org's account, since the protocol has no delegated write
  credential (§ 5, "Where org records live"; now the top § 9 unknown); a replier hearing their
  own reply needs no `read_self` scope (§ 5, "Spaces public beta"); the
  `audio.voxpop.space.replies` space type must be published before the first org space; no
  member reads a reply space on the host, with `allowedApps` as a backstop; and a protocol
  `deleteSpace` deletes kept replies (§ 5, "Reply spaces"; open question 11). Later the same day,
  checked against the [launch post](https://atproto.com/blog/the-spaces-public-beta-is-now-live)
  and its guides: the beta is live on Bluesky's PDS fleet and over 1,300 hosts; the SDK is
  `@atproto/lex-space`; the space-type lexicon also takes a `key` (`tid` here); an org reply
  needs the org's account to be active; delegation doesn't open up to repliers (open question
  10); and the Atmosphere Groups spec, which the post links, is now a § 9 unknown.
- **2026-12-02:** read the [Atmosphere Groups](https://www.atmospheregroups.org/spec/) spec
  (beta, commit 6bb0f3a), which supersedes the opensocial.group proposal (§ 5, "The org as a
  group"). It answers phase 6's largest unknown: the group host is the OAuth server for the group
  account, and Vox Pop writes as the org through a shared application session an admin
  authorizes, which narrows if that admin loses their role. Group spaces use `org.atgrp.policy`,
  which has no `allowedApps`; the org's admins can read every reply space (open question 12).
  Acceptance comes from the member's own PDS; invites arrive in the invitee's `inbox` space.
  Later the same day, open question 12 decided: admins' access is accepted and disclosed (§ 3),
  and the capture-surface line now gates the first org reply, not only opening replies.
- **2026-12-02 (spike):** ran phase 6 against `group-host` 0.9.0 locally ([spike](../docs/atmosphere-groups-spike-2026-12.md)). The
  group-account session works as § 5 describes. Corrections: a reply space's policy must grant
  the approving role write `permissions` (an empty one refuses the group too); nobody reads a
  reply space, admins included, short of moving the group; demotion shows on write, not on
  refresh; deleting a space loses its replies for good; the space type needn't be published for
  the host; key custody is a steward recovery key. New: open question 13, then decided the
  same day: a `replies-reader` role in every reply space's policy, held by nobody by default.
- **2026-12-14:** § 1's "the prompt stays public" narrowed for personal prompts, which a creator
  can now unlist ([decision](../docs/decisions/unlisted-prompts.md)). Org prompts unchanged.
- **2026-12-15:** phases 1–4 built. Two departures from §§ 7–8: org reads are path-scoped
  (`/organizations/{orgId}/…`) and the dashboard's context is `?org=`, because `switch-org` never
  re-mints the session's `currentOrg` claim; and the org audience carries no phone numbers.
  Org prompts cannot be unlisted until orgs can decide that. Departure, deactivation and erasure
  of a recorder, and admin management of other members' prompts, are open (§ 2).
- **2026-12-15 (phase 5):** reply access redecided as Slack's public channel: every member hears
  every org prompt's replies, and the inbox is a filter (mine and followed) rather than a
  permission (§ 3). Dropped: the per-prompt setting, the org default, Request access and
  "private is the default". Decided with it: the org owns its prompts (admins and owners manage
  any of them; a leaver loses access; erasure should remove only the recorder's name, which
  needs phase 6), and unlisting org prompts is an admin setting, off by default. On a group host
  this lets a reply space's policy grant `read` to `member` (§ 5), which retires `replies-reader`
  and the admins-move-the-group caveat (open questions 12 and 13). Built the same day.
- **2026-12-24:** audited the group write path against the Spaces lexicons, `group-host` and
  Bluesky's Bulletin sample app. Fixed it, and turned linking off until it has run against a real
  host (§ 5, "Linking is off"). Brought the rest of this spec up to date with phase 6 as built.
