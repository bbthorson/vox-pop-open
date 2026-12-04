---
status: active
last_validated: 2026-12-04
---

# Settings and channels

What the settings surface is today, on web and mobile, and how the one channel
with real configuration (the phone) is modelled. The 2026-06 design this
replaces, an inbound/outbound "channels" spine for all of settings, is in
[`archive/channels-2026-06.md`](archive/channels-2026-06.md) for its reasoning.

## Principles

1. **Sign-in is AT Protocol, and only that.** The user's PDS does
   authentication. Vox Pop keeps no email, no password and no second factor of
   its own, so none of those appear in settings (decided 2026-10-28).
2. **Personal settings are personal.** An organization's settings (creating it,
   its members, its profile, its default reply access) belong to the org, not
   to a row in a person's settings. A person's settings only list which orgs
   they belong to.
3. **Say what is true.** No row describes something that does not happen: no
   "account recovery" email nothing sends to, no "second factor" nothing asks
   for, no `sip:` address nobody can dial, no paid upsell over screens that are
   not built.
4. **One registry, two apps.** Sections, their order, labels and blurbs live in
   `packages/shared/types/settings.ts`, read by `apps/web` and `apps/mobile`
   alike. A deep link like `/settings/calls` resolves on both.

## The sections

The hub (`/settings`) is an identity header, then section rows sorted into
labelled groups, then sign-out (decided 2026-12-04). Groups are
`SETTINGS_GROUPS` and each section names its `group`; both apps render
`settingsGroupsFor(platform)`, so a section's place is decided once.

| Group | Section | Segment | Holds | Platforms |
| :--- | :--- | :--- | :--- | :--- |
| You | Public profile | `profile` | Name, handle, photo, bio, links, the "show my Bluesky" opt-in. Everything on it is published. | web, mobile |
| You | Account | `account` | Bluesky identity, the account's phone number, and deletion in a danger block. | web, mobile |
| Calls & replies | Phone & voicemail | `calls` | Call forwarding, then the voicemail prompt and the keypad menu; the screening allowlist on mobile; "Answer in the app" (SIP) as a mobile roadmap row. | web, mobile |
| Calls & replies | Notifications | `notifications` | The push switch for this device. Where per-event preferences will go. | web, mobile |
| Developers | Developers | `developers` | API keys. Exports, webhooks and the API docs link join it. | web |
| Organizations | Organizations | `organizations` | The memberships list. Both hubs show this row only to someone in at least one org. | web, mobile |

Mobile adds a "This device" group holding Unsaved changes (`/sync`), outside
the registry because only a local-first client has unsaved writes.

### Why groups

The hub was one flat list whose rows were different kinds of thing: what
visitors see, one channel's configuration, this device's alerts, and an
"Account & security" that held whatever was left over (API keys on web, org
memberships on mobile). A new capability had no row to join, so it became
another row or went into Account. Now it joins a group:

- **You** is identity. Account holds sign-in, the phone number and deletion,
  and nothing else; "security" left its name because there is no password or
  second factor here to secure.
- **Calls & replies** is how replies reach you and how you hear about them.
  In-app answering, dedicated numbers, capture-all-calling and callbacks land
  here, and screening can become its own section here when web has a screen.
- **Developers** is programmatic access, which is not an account setting.
- **Organizations** lists memberships and is the way in to each org's own
  settings once they exist (`specs/organizations.md` § 11). Prompts are made as
  yourself or as an org, chosen where the prompt is made, so the hub has no
  personal/org switcher: personal settings stay personal.
- **Plan** arrives with billing as its own group, between Calls & replies and
  Developers.

The identity header (photo, name, handle, a "Public page" link) replaced a
"View your public page" card that sat above the rows as though it were a
setting.

Status lines under hub rows are for things worth knowing before the tap: a
missing handle on Public profile, "Creator Pro" on Phone & voicemail for a free
account (forwarding is paid, and nothing else in the section acts without it),
and the membership count on Organizations.

### Settings name the feature they configure

A section or row can name its `docs/features.yaml` id in `feature` (decided
2026-12-04). The registry stays the menu (where a setting sits, what it is
called, which platforms show it); each app still draws its own controls,
because forwarding is a wizard, the phone number needs a code, and API keys
show a secret once, so a form generated from config would be all exceptions.
What the link buys:

- **Locks come from the gate.** `settingsLock(descriptor, plan)` reads the
  feature's plan from `FEATURE_REQUIRED_PLAN`, so "Creator Pro" over Phone &
  voicemail is derived on both hubs rather than typed into each. Mobile shows
  it now too; it did not before.
- **"Soon" agrees with the catalog.** `features.test.ts` fails if a row's
  `comingSoon` disagrees with its feature's status (`planned` or `building`),
  if a roadmap row names no feature, or if a link points at a missing, removed
  or superseded feature.
- **A setting cannot go missing.** A catalog feature whose `surfaces` cite a
  settings screen must be linked from some row.

`comingSoon` stays a field rather than being computed, because the YAML is not
loaded at runtime; the test is what makes it impossible for the two to differ.

### The phone number is an identity, not a factor

Account's "Phone number" is the number that resolves to this
account. A voicemail left from it, or a reply page verified with it, lands as
this user rather than minting a stranger (`findOrCreateAuthUserByPhone` in
`apps/vox-pop-api/src/adapters/outbound/postgres/user-auth.ts`). Nothing asks
for it at sign-in, and call forwarding does not use it: that wizard asks for
the number to forward. It was labelled "two-factor authentication" until
2026-10-28.

### Phone & voicemail order

A call arrives through forwarding, hears the voicemail prompt, and may dial a
keypad code. The screen is ordered the same way. For a free account the
forwarding upsell is the first thing on the page, and the greeting and keypad
stay editable beneath it with a line saying they wait on forwarding, because an
account that lapsed still has a saved menu worth seeing.

## Channels

`packages/shared/types/channels.ts` is the static descriptor registry, and
`GET /api/v1/users/me/channels`
(`apps/vox-pop-api/src/adapters/inbound/rest/users-channels.ts`) projects
per-user state onto it. **It has no client since 2026-10-28,** when the hub's
inbound-channels strip was removed: with SIP not provisioned the strip said
"web capture is always on" and "phone", and it rendered nothing while loading
or on a failed request, which left the calls section with no way in from the hub.

The phone is the only channel with configuration:

- **Inbound "Phone"** is call forwarding, the `telephony` connector.
- **Outbound "Phone voicemail"** is the same connector's other face: the IVR
  plays the voicemail prompt and offers any prompt with a keypad code. The
  binding lives on `user_app_state.voicemail` (default prompt plus a
  `digits → postId` map), edited on the Phone & voicemail screen.
- **SIP is planned, not an ingress.** The IVR can resolve a `sip:handle@domain`
  destination and `user_sip` can hold credentials, but nothing provisions an
  endpoint or writes that table. The intended version is the mobile app acting
  as its own softphone, routed by app identity rather than a public `sip:`
  address (`specs/future/cloud-call-routing.md` § 4). `telephony.sip` in
  `docs/features.yaml`.

Web capture and the embed are always on and have nothing to configure. Outbound
distribution is the per-prompt share dialog, not a configured channel: Bluesky
publishing was dropped on 2026-07-21, though its descriptor is still registered.

## Open

- **The channels read-model has no reader.** Either a hub status line uses it
  (Phone & voicemail could say "Forwarding on"), or it and the dropped
  `bluesky-publishing` and unbuilt `sms-invites` descriptors go. Decide when
  the next channel with real configuration appears.
- **Org settings have no home yet.** When org management is built, it lives
  with the org (`specs/organizations.md` § 11), not here. The Organizations
  group is the way in: each membership row links to that org's settings once
  they exist.
- **Notification preferences.** The section exists so preferences have
  somewhere to land; none are designed.
- **A Plan group** arrives with billing (`specs/future/billing-stripe.md`
  § 7), as its own group and section rather than a row in Account.
