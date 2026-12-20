---
status: design
last_validated: 2026-12-20
---

# Repliers' atproto identities and follow graphs in People

> **Status: design, for review (2026-12-20).** Nothing here is built. Read
> [`contact-creation.md`](contact-creation.md) § 3 first: its invariants A to D
> (no directory reads, reachability from replies only, no notification,
> viewer-scoped) all apply here and are not restated.

## 1. Where things stand

Most repliers have no atproto account. They verify a phone number by SMS, or
leave a voicemail, and Vox Pop is their bridge: the reply is kept under the
prompt's authority, not in any repo of theirs. That stays true.

Some do have one, and the capture page already lets them use it. "Sign in with
your atproto account" on a public prompt (`apps/public/src/lib/atproto-responder.ts`,
`apps/web/src/lib/atproto/responder-handoff.ts`) proves their DID, finds or
creates a Vox Pop user for it, and the reply goes up with that DID as its
`authorDid`. So for those repliers we already know the DID, but the creator's
People list throws it away:

- `GET /api/v1/people` (`apps/vox-pop-api/src/adapters/inbound/rest/people.ts`)
  builds each person's profile by hand, and `bluesky` isn't one of the
  fields it copies.
- A replier who started with SMS and has an atproto account too can't connect
  the two. Signing in with atproto on a later reply makes a second Vox Pop
  account, and the creator sees two people.

## 2. What this adds

1. **Show the atproto handle** of a replier who proved one, in People and in
   the person's detail, linked to their profile.
2. **Let a phone replier add their atproto account,** from the thank-you
   screen after a reply. Their own proof links it to their own Vox Pop
   account. Nobody else can do it for them.
3. **Show how they relate to the creator on the network:** follows you, you
   follow them, mutual, plus their follower count and bio. Then the creator
   can sort and filter People on it.

All of it is read-only on the network. Vox Pop writes nothing to anyone's repo
and asks for no permission beyond sign-in's `atproto`.

## 3. Decisions

### 3.1 Only the replier can attach a DID

A DID reaches a replier's Vox Pop account in one way: the replier completes
atproto OAuth while signed in as that account. A creator's assertion ("this
number is @alice") stays what it is today: a private, viewer-scoped merge
(invariant D) that never sets anyone's DID.

The link flow, on the reply-sent screen for a replier who signed in by SMS:

1. "Add your Bluesky account (optional)". The copy says what the creator will
   see once it's added: their handle and profile in place of their phone
   number (§ 3.2).
2. The usual responder ceremony, with a new flow mode `link-responder` that
   carries the responder session's uid. The callback links the DID to that uid
   (`setBlueskyIdentity`, which already refuses a DID linked to another account).
3. If the DID already has its own Vox Pop account, nothing is merged. Two
   accounts with history can't be merged safely from a capture page. The
   replier is told the account is already in use. The creator can still merge
   the two in their own People view, as today.

### 3.2 The phone number goes when the handle arrives

`apps/vox-pop-api/src/lib/contact-pii.ts` already decides this: a creator never
sees a replier's phone number beside a public identity, and "a number-only
contact that later gains a handle loses the number on the next read". A linked
atproto account is a public identity, so the same rule applies. The creator
had the number before, but from the moment of linking they see the handle
instead. Telephony keeps the number, since voicemail routing needs it.

That rule is what makes linking safe to offer. Without it, linking would
publish "this public account's phone number" to every creator the replier ever
answered.

### 3.3 Where the handle shows

`EnrichedReplier.profile.bluesky` (`{ handle, did }`) is filled for a replier
with a linked DID, **to the creator they replied to only**. It doesn't depend on
`showBlueskyPublicly`: that setting is about the replier's public Vox Pop
profile, while this is about the person they chose to answer with their atproto
account. The reply itself already carries the DID.

The handle is refreshed when the replier signs in (done since 2026-12-19,
`refreshBlueskyHandle`), and is never shown if it failed verification: in that
case the creator sees the DID's profile name and a link by DID.

### 3.4 The follow graph

All of it is public on the network, read from Bluesky's public AppView
(`public.api.bsky.app`), unauthenticated:

- `app.bsky.graph.getRelationships` with `actor` = the creator's DID and
  `others` = their repliers' DIDs, 30 at a time: follows you, you follow them.
- `app.bsky.actor.getProfiles`, 25 at a time: display name, avatar, bio,
  follower and following counts.

These are kept in a cache table keyed by (creator DID, replier DID), with
`fetched_at`. People reads the cache and never waits on the AppView. A stale or
missing row is queued for refresh after the response (`runAfterResponse`), and
the hourly cron refreshes whatever was read in the last week and is older than
a day. A creator with 2,000 atproto repliers costs about 70 AppView calls a
day.

Only repliers with a linked DID are looked up. Phone-only repliers never are,
because there's nothing public to match them on. That is invariant A, and it
rules out matching a phone number against Bluesky entirely.

A creator who hasn't linked a DID gets the profile half and not the
relationship half.

### 3.5 What the creator can do with it

- A badge on each person: **Follows you**, **You follow**, **Mutual**.
- Sort by follower count. Filter by any of the three badges.
- The detail panel: the replier's atproto avatar, bio and counts, and "Open on
  Bluesky".
- "Follow on Bluesky" is a link to their profile on bsky.app. Following from
  Vox Pop would need a write permission, and the guidelines' narrowest-scope
  rule says no.

### 3.6 Mobile

The contacts CRM in apps/mobile syncs People through the same endpoint, so it
gains the handle and the relationship badges as fields on the synced row. The
local op-sqlite schema gets the columns. The phone's address book never meets
the network: imported contacts are matched only against the creator's own
repliers, as they are now.

### 3.7 Orgs

On an org prompt, the org's People (`GET /organizations/{orgId}/people`)
shows the handle and profile too. Relationships are to the org's DID, so they
read "follows the org".

## 4. What this deliberately doesn't do

- **No discovery of people who haven't replied.** "Your followers who haven't
  answered yet" is outreach, and it puts people in the CRM who did nothing
  toward this creator. Revisit separately.
- **No notification** to a replier when a creator looks at them (invariant C).
- **No matching a phone number to an atproto account,** ever, by any route
  except the replier's own sign-in (§ 3.1).
- **No moving replies to the replier's own repo.** Replies stay under the
  prompt's authority. Writing them to the replier's PDS needs their write
  permission, and is the larger question of whether a reply is theirs to
  publish. It belongs in `specs/organizations.md` § 5 (reply spaces), not here.

## 5. Phases

- **P1, show what we know.** Fill `profile.bluesky` in both People routes, with
  a contract test that phone and handle never come back together. The handle
  and link go in the People UI on web and mobile. Small; no new data.
- **P2, link.** The `link-responder` mode, the reply-sent prompt, and the
  already-in-use refusal.
- **P3, graph.** The cache table and migration, the AppView client (with
  `redirect: 'manual'` and timeouts, like `atproto-profile-import.ts`), the
  refresh, the badges, sort and filter.

Each phase gets its `docs/features.yaml` entry when it ships.

## 6. Open questions for the maintainer

1. § 3.2 drops the phone number from the creator's view when a replier links
   an atproto account. A creator who calls people back would lose that.
   Keep the rule, or ask the replier whether to keep sharing their number?
2. Should the reply-sent prompt in § 3.1 appear every time, or only once per
   replier?
3. Is follower count worth showing, or does it push creators to rank their
   audience by status? Mutuals and "follows you" are the useful part.
