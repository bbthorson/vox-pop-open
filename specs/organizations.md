---
status: draft
last_validated: 2026-11-22
---

# Organizations

> **Status:** design, decided 2026-10-11 and revised four times since (the log is § 12). The
> org *container* (CRUD, members, roles, invites, context switching) ships and works; nothing it
> contains is scoped by it yet. The first slice of phase 5 is built: **reply spaces for personal
> prompts** (§ 5, § 6).
> **Where it stands (2026-11-14):** an org is an **atmospheric group** (opensocial.group), and a
> group's host is its PDS, so an org's prompts and reply spaces live on the group host
> (**opensocial.fyi** for the prototype) and reach Antiphony as **remote posts** (§ 5). Antiphony
> never calls Vox Pop to ask who may read a space; Vox Pop decides before it hands out a playback
> URL (§ 8). The **Spaces public beta starts 2026-12-01**; what it changes here is § 5, "Spaces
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
  prompt" or "people the author approved". An opensocial host offers only flat roles
  (the proposal, checked 2026-11-14), so the rule lives entirely in Vox Pop's own access check
  (§ 8), with the space on the host readable only by the role Vox Pop writes as.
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
- Vox Pop writes replies there **as the org**, with a session the group host hands over to it
  (an admin's delegated credential, not a key Vox Pop holds).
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
section is taken from Antiphony's description of what is deployed (contract 0.10.8), and none of
it has been run from this repo yet.

**A public org prompt** (`at://{orgDid}/dev.antiphony.audio.post/{rkey}`):

1. Write the record and its blob to the org's repo on the group host.
2. Register it with Antiphony by `{ uri, cid }`. Antiphony fetches the record and blob itself
   and verifies both.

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

> **Personal prompts: built.** **Org prompts: not built, and no longer blocked on Antiphony**
> (2026-11-11). For an org, `{authority}` below is the org's DID and the space lives on its group
> host, not in Antiphony; its replies reach Antiphony as remote posts (above).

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

### Spaces public beta (checked 2026-11-14, re-checked 2026-11-22)

The Spaces public beta starts **2026-12-01**. That day the reference PDS and Bluesky's PDS fleet
switch to the 2026-11-12 alpha protocol, and earlier alphas stop working with them
([announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta); Antiphony's
side is [antiphony#252](https://github.com/bbthorson/antiphony/pull/252) and its
`specs/spaces-beta-readiness.md`). Checked against this repo:

| Concern | Vox Pop today | Action |
| :--- | :--- | :--- |
| Spaces SDK packages (`@atproto/*` alpha builds) | None. `apps/web` signs in with `@bbthorson/atproto-cf-auth` on the stable `@atproto/oauth-client`, which isn't a Spaces package | None |
| OAuth scopes | `atproto` only, for creators and repliers | None now; see "When this is built" below |
| `audio.voxpop.space.replies` lexicon | Not published or vendored: a constant in `packages/shared/nsid.ts` | Publish it with `title` (not `name`) if it is ever published |
| Personal reply spaces | Antiphony's `PUT` / `DELETE /api/v1/spaces`, both policies `managing-app` | None: those policy names are Antiphony's own and never reach another host. Antiphony's REST contract is unchanged (0.10.9) |
| Org reply spaces, remote posts, delegation, rechecks | Not built. The webhook receiver logs `remote.*` events and does nothing | None |
| Managing-app endpoint | None served, none planned (§ 8) | None |
| Alpha PDS (`pds-spaces-alpha`, `spaces-alpha.host.bsky.network`) | Not used | None |
| Space URIs | Nothing stores one (Postgres keys by post id). The BFF builds and parses them only in `apps/vox-pop-api/src/lib/space-uri.ts` | Change that one file if the format changes |
| Clients holding URIs | apps/mobile's `inbox_cache` keys replies by post id and keeps a URI only for prompts, which are public. `PromptRecord.atprotoUri` (`at://` regex) is filled only for prompts | None |
| Remote-post registration (delegation or push) | Neither is built, so there is no delegated registration to fall back from | When it is built, fall back to push on `422 REMOTE_RECORD_INVALID` (below) |

**The space URI format may change before the beta.** The protocol team expects
`at:space/<authority>/<type>/<skey>/<author>/<collection>/<rkey>` in place of
`at://<authority>/space/…` (about 75% likely, decided after the IETF meeting the week of
2026-11-16; [discussion](https://discourse.atmosphere.community/t/combined-uri-syntax-proposal-at-public-and-at-space/1393)).
Public URIs keep `at://`. Personal reply spaces have held replies since 2026-10-11, so replies
under the old form already exist on Antiphony. Moving them is Antiphony's job (one contract
minor, per its readiness spec). Vox Pop reads only the post id, the last segment in both forms,
so nothing here moves. **Put no org reply in a space until the format is announced.**

*Re-checked 2026-11-22*, against Antiphony's contract 0.10.9, `@antiphony/shared` 0.14.1 and its
pin of `0.0.0-spaces-alpha-20261117141222`: the code still uses none of the alpha names, and the
table above stands. The URI decision is still open after IETF 127. If it lands on `at:space/`,
**Antiphony switches outright in contract 0.11, with no window that accepts both forms**. For
Vox Pop that means raising the `@antiphony/shared` pin and changing the builders in
`space-uri.ts`, which only the dev stub uses. Production code reads only the last segment, so
nothing else changes.

**What opensocial.fyi accepts (checked 2026-11-14).** The opensocial.group proposal models
access as **flat RBAC**: each space has an `access` record granting roles scopes on it, "no
deny rules or caveats", and no managed-space or managing-app policy. The proposal still calls
itself "a peer of the simplespace implementation", which the 2026-11-12 alpha removed, and the
host's `describeServer` reports `spacesAlpha: true`. So it hasn't visibly been updated for the
beta, and Antiphony's readiness spec expects it may lag and plans a live check after
2026-12-01. This settles the plan: **flat roles on the host, the finer rule in Vox Pop's own
access check** (§ 8). Re-check before building phase 6.

Nothing found blocks the later move of org membership into the group's members space, with
Postgres as an index of it (§ 5, "The org as a group"; Antiphony's `audio-service-and-groups.md`
step 5). The proposal's flat roles hold `owner` / `admin` / `member` as they are. It waits on the
host moving to the beta protocol, not on anything in this repo.

**When this is built, use the beta names**, not the alpha ones:

- **Scopes.** A named space scope's parameter is `spaceType`, not `type`:
  `space?spaceType=audio.voxpop.space.replies&authority=*`. The positional form
  `space:audio.voxpop.space.replies?authority=*` is unchanged. A replier who signs in only to
  hear their own reply needs `read_self`. A session that mints delegation tokens for Antiphony
  needs `read`.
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
- **Space reads**, if Vox Pop ever reads space records itself: consider `@atproto/lex-space`
  (Antiphony moved onto it) over hand-written `authorizeSpaceSync` and RFC 9421 MAC code.

## 6. Write paths

### Prompt create

`POST /api/v1/prompts` already accepts `orgId`. Make it mean something:

1. If `orgId` is present, assert the author is a **member** (`getMemberRole`; this is
   membership, not ownership). Non-member → 403.
2. If the org has no DID yet, create its group on the group host (opensocial.fyi for the
   prototype), keeping the rotation key. *(Not built.)*
3. Create the post under the right authority, with the creator as the acting actor, then create
   its reply space. A personal prompt goes to Antiphony under Vox Pop's DID
   (`PUT /api/v1/spaces/audio.voxpop.space.replies/{promptRkey}`; built). An org prompt goes to
   the org's repo on its group host, written as the org with a handed-over session, then is
   registered with Antiphony as a remote post; its reply space is created on the group host, not
   on Antiphony. *(Not built; § 5, "Remote posts".)*
4. Write the org → prompt index and reverse pointer, and the prompt's reply access from the
   org's default.

If the index write fails after the post exists, fail the request and surface it: a prompt that
is real but invisible to its org is a silent wrong answer.

### Reply create

`createReplyOrchestrated` (`apps/vox-pop-api/src/lib/reply-creation.ts`) already resolves the
thread's root author and updates the personal rollup. Add:

1. Upload the reply's audio into the prompt's reply space, and create the reply there. For an
   org prompt that is three steps (§ 5, "Remote posts"): write to the group host, upload the
   bytes to Antiphony with `remoteSpace`, register with the record. Record the replier against
   the reply's URI in Vox Pop's own data, since the remote post carries no `authorId`.
2. Point-read the reverse pointer. If the prompt belongs to an org, also increment the org
   people rollup, bumping `memberCounts[rootAuthorUid]`. Best-effort and off the response path,
   like the personal rollup: a dropped increment is a wrong count, not a lost reply.

**No backfill.** Rollups and indexes start empty and fill forward.

## 7. Read paths

- **`GET /organizations/{orgId}/prompts`:** membership gate, page the index by `createdAt`
  desc, hydrate each post from Antiphony (N point reads, N ≤ page size). Pagination is app-side.
  A 404 on hydrate means the post was deleted upstream: drop and prune the row. Once an org's
  prompts are remote posts, hydrate by URI with `getRemotePosts` (25 URIs a call; a URI that
  isn't registered is left out, not an error).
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
- **Reply content:** the prompt's reply access, answered by one function in the BFF, called
  before any signed playback URL or transcript leaves it. Antiphony does not call Vox Pop for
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
| **1** | Write side: `orgId` on prompt create → index + reverse pointer; membership gate | No, but stops discarding the data |
| **2** | Org prompt reads: the org's prompt list and the public profile | Yes: orgs stop lying |
| **3** | Org people rollup on the reply path + org-scoped People tab | Yes: the actual feature |
| **4** | Org-scoped notes and tags | Yes: team CRM |
| **5** | Reply spaces for every prompt; reply access settings and Request access; the capture-surface line | Yes. Reply spaces for personal prompts are built; the rest is not |
| **6** | Org DIDs: the group created at the first kept org post, prompts and reply spaces on the group host and registered with Antiphony as remote posts, org URLs and branding. Not blocked on Antiphony since 2026-11-11; needs the OAuth client work in [`docs/roadmap.md`](../docs/roadmap.md) and a first run against opensocial.fyi | Yes |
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
keeping. *Revised 2026-11-02:* "writes under an authority other than Vox Pop's" and "org DID
minting" are no longer Antiphony's to provide; they are the group host's (§ 5, "Where org records
live"). *Revised 2026-11-11:* `checkUserAccess` is not coming from Antiphony at all (§ 8), and a
reply's placement in a space on a group host is the remote-post push path (§ 5), which is
deployed.

### Unblocked now vs. blocked (2026-11-02)

**Unblocked: none of these touch an org's DID or where its records live.**

- Phases 1–4: the org → prompt index and membership gate, org prompt reads, the org people
  rollup, org-scoped notes and tags. All app-tier Postgres. An org prompt is posted under Vox
  Pop's DID until phase 6, and the index points at it wherever it lives.
- The org create/manage UI and org settings (§ 11), with invites by handle or DID.
- Per-prompt reply access and Request access for personal prompts, and the access check
  behind them (§ 8). It is the BFF's own function; nothing calls it from outside.
- The capture-surface consent line (open question 7).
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

- How opensocial.fyi issues space credentials. Antiphony has had no conformance run against a
  real opensocial host; the push path is chosen because it doesn't depend on this.
- Whether the live host matches the proposal's flat roles (answered from the proposal on
  2026-11-14, § 5, "Spaces public beta"), and when it moves to the beta protocol.
- Whether a member's acceptance record must be written from their own PDS. The proposal text
  implies yes, and that acceptance controls roster listing, not access. Unconfirmed.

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
6. **Can a replier hear their own reply** through Vox Pop? Possible: Vox Pop decides access
   itself (§ 8).
7. **The consent line** on the capture surface ("your reply goes to Acme's team") is required
   before any org opens its replies to members (§ 3), and isn't written yet.
8. **Moving to XRPC.** *Decided 2026-11-11:* every new Antiphony call goes over XRPC now
   (remote posts and stats to begin with); existing REST calls stay until Antiphony 1.0. Upload,
   spaces, DIDs, deletion and the hosted post list are REST only upstream, and there is no
   generated client yet, so the XRPC calls are plain `fetch` behind the existing client. The
   cross-repo open items are listed in Antiphony's
   [`xrpc-surface.md`](https://github.com/bbthorson/antiphony/blob/master/specs/xrpc-surface.md) §§ 6–7.

9. **Which group host runs org groups.** *Decided 2026-11-11 for the prototype:*
   opensocial.fyi, with the group's rotation key kept by whoever creates it. Which host runs
   production orgs, and whether Vox Pop ever self-hosts, stay open. So does whether a member's
   acceptance must come from their own PDS (most can't hold space records yet).
10. **Push or delegation.** Push first (decided 2026-11-11). Delegation removes the
    unregister-on-delete duty for records Antiphony can read itself, but needs a member with a
    spaces-capable PDS, so SMS replies stay on push either way.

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
