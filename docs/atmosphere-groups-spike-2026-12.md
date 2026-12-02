---
status: draft
last_validated: 2026-12-02
---

# Atmosphere Groups design spike (2026-12-02)

A one-day spike for phase 6 of [`specs/organizations.md`](../specs/organizations.md): can Vox Pop
act as an org's group the way the spec plans, on a real group host? It ran Bluesky's open-source
[group-host](https://github.com/bluesky-social/group-host) **0.9.0** locally, over the reference
PDS and a PLC directory from its own test harness. The script is
`scripts/spikes/atmosphere-groups.mjs`. Every result below is from a run, not from the docs.

**What wasn't covered:** a real opensocial.fyi host, members on Bluesky's PDSes, blobs in a space,
Antiphony's push registration, and a confidential OAuth client. The PDS in the run didn't support
spaces, and none of the steps needed it: they all run between Vox Pop and the group host.

## The answers

| Question | Answer | How |
| :--- | :--- | :--- |
| Can Vox Pop get a session as the group? | **Yes.** An admin approves it; the token's `sub` is the group, and the host adds `member`, the approving admin's DID | OAuth with PAR and DPoP at the host; the admin approves with `org.atgrp.internal.approveAuthorization`, by service auth from their own PDS (the console does the same) |
| Can it create a reply space and write a reply as the group? | **Yes, but not with an empty policy.** With `grants: []`, writing as the group is refused: "the member who signed this app in may no longer write dev.antiphony.audio.post as the group". Acting as the group in a space takes a `permissions` grant there to a role the approving member holds | `createSpace`, then `com.atproto.space.createRecord` (it needs `repo`, the group's DID) |
| Does one approval cover later prompts' spaces? | **Yes.** The scope names the space type, not a space, and a session approved before any reply space existed wrote into ones made later | Two prompts' spaces from one session |
| Who reads a reply space whose policy grants no `read`? | **Nobody.** Not the admin who approved Vox Pop (`NotAuthorized`), not a member, not Vox Pop's session (`getDelegationToken`: "you do not read this space"). A role holding `space:…?action=read` as a *permission* doesn't count: reading is the policy's `read` | `listSpaceRecords` per member; `getDelegationToken` per session |
| Can an admin open such a space to themselves? | **Not on this host.** `updateSpace` adding `read` for `admin` is refused: "you do not read this space, to let others". The host lets a caller give only access they already hold there | `updateSpace` with the admin's session |
| Does a reader role work? | **Yes.** A policy granting `read` to `replies-reader` (held by nobody) kept everyone out, an admin included, until the admin assigned themselves the role; then they read. A plain member couldn't assign it to themselves, and could see on the roster that the admin held it. **The role must exist first:** `createSpace` refuses a policy naming a missing role | `role set`, `createSpace`, `member assign`, `listSpaceRecords` |
| Is there any way for an admin to read? | **Yes, by moving the group.** A member holding `group.configure` (the default `admin`) can move the group to a host where they may start groups, and the destination pulls every space repo. Not run; from `docs/design/moving.md` | — |
| What does demoting the approving admin do? | **Writes stop at once** (`403 Forbidden`). A token refresh **still succeeds** and returns the old scope string, so a refresh can't detect it; only the next write can | `atgrp member assign` by a second admin |
| What does removing them do? | **The session ends** (`401 invalid_token`). Another admin re-approves, and writes resume | `atgrp member eject`; a second approval |
| Does `deleteSpace` take the replies? | **Yes**, and recreating the same type and skey doesn't bring them back. Only the policy record remains | Delete, recreate, list |
| Does `unlisted` keep reply spaces out of the index? | **Yes.** The group's spaces list showed only `meta` and `members` | `getGroup` |
| Must the space type's lexicon be published? | **Not for the group host.** It made the space with type resolution switched off (`DNS_SERVERS` pointed nowhere). A *member's* PDS needs it to grant a `space:` scope, which Vox Pop never asks a member for | — |
| Can Vox Pop create the org's group itself? | **Yes, with `provisionGroup`,** if the host lists Vox Pop's client in `PROVISIONING_CLIENTS`: one call makes the group and returns a session narrowed to the founder's roles. Otherwise the founder goes through the host's own `prompt=create` sign-in | `org.atgrp.internal.provisionGroup`, service auth from the founder |
| How do members join? | **A membership only admits someone who asked.** `requestJoin` (service auth from their PDS) or an invite comes first; writing a membership for anyone else fails `JoinRequestNotFound` | `org.atgrp.requestJoin`, then `atgrp member assign` |
| Who holds the group's DID? | **The host** makes it and signs with its own rotation key. Stewards can add up to four **recovery keys** that outrank it, and can move the group without the host. From `docs/design/groups.md` and `recovery.md` | — |
| How long does a session last? | One-hour access tokens with refresh. A grant lapses after **14 days unrefreshed for a public client, 90 for a confidential one** (`docs/design/signing-in.md`) | — |

## What this changes in the plan

1. **The reply-space policy can't be empty.** It grants the role that approves Vox Pop (the
   default `admin`) permission to write replies as the group, and gives `read` and `write` (as
   themselves) to nobody:

   ```json
   { "$type": "org.atgrp.policy", "unlisted": true, "publicRead": false,
     "grants": [{ "role": "admin", "read": false, "write": false,
                  "permissions": ["space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post&action=create&action=update&action=delete"] },
                { "role": "replies-reader", "read": true, "write": false }] }
   ```

   If an org renames or splits `admin`, the policy has to name whatever role approves Vox Pop.
2. **Admins can't read replies through apps on this host.** The decision on open question 12
   (accept and disclose) still stands, because moving the group exposes everything and other
   hosts may differ. But the plain path "any admin, through any app" is closed here.
3. **Without a reader role, nobody could read the replies back, the org included.** Nobody can
   grant `read` later, so it has to be in the policy at creation. Decided (open question 13):
   every reply space grants `read` to `replies-reader`, which nobody holds by default and an
   admin assigns. Vox Pop writes that role when it first connects to an org, since a policy
   can't name a role that doesn't exist yet.
4. **Vox Pop must not depend on reading the group host.** It can't buy a delegation token for a
   space it doesn't read, so Antiphony's delegation path is out for org replies; the push path
   (already the plan) is the only one. Attribution and playback come from Postgres and Antiphony.
5. **Session health is detected on write, not on refresh.** Treat `403 Forbidden` on a reply
   write as "the approving admin lost the role" and `401 invalid_token` as "they left". Queue the
   reply and ask the org's admins to re-approve. Use a confidential client so an idle org's
   grant lasts 90 days, not 14.
6. **Key custody is a steward recovery key,** not "whoever creates the DID keeps the rotation
   key". The host always holds one rotation key; the org (or Vox Pop for it) holds a recovery key
   ahead of it.
7. **Publishing the space type is no longer a phase 6 prerequisite.** The group host doesn't
   resolve it. Publish it anyway when member-side scopes ever matter.
