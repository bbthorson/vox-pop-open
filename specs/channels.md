---
status: active
last_validated: 2026-10-28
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

The hub (`/settings`) is a list of rows plus sign-out. In registry order:

| Section | Segment | Holds | Platforms |
| :--- | :--- | :--- | :--- |
| Public profile | `profile` | Name, handle, photo, bio, links, the "show my Bluesky" opt-in. Everything on it is published. | web, mobile |
| Call routing | `calls` | Call forwarding, then the voicemail prompt and the keypad menu; the screening allowlist on mobile; "Answer in the app" (SIP) as a mobile roadmap row. | web, mobile |
| Notifications | `notifications` | The push switch for this device. Where per-event preferences will go. | web, mobile |
| Account & security | `account` | Bluesky identity, the account's phone number, API keys (web), org memberships (mobile), and deletion in a danger block. | web, mobile |
| Organizations | `organizations` | The memberships list. The web hub shows this row only to someone in at least one org. | web |

Status lines under hub rows are for things worth knowing before the tap: a
missing handle on Public profile, "Creator Pro" on Call routing for a free
account (forwarding is paid, and nothing else in the section acts without it),
and the membership count on Organizations.

### The phone number is an identity, not a factor

Account & security's "Phone number" is the number that resolves to this
account. A voicemail left from it, or a reply page verified with it, lands as
this user rather than minting a stranger (`findOrCreateAuthUserByPhone` in
`apps/vox-pop-api/src/adapters/outbound/postgres/user-auth.ts`). Nothing asks
for it at sign-in, and call forwarding does not use it: that wizard asks for
the number to forward. It was labelled "two-factor authentication" until
2026-10-28.

### Call routing order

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
or on a failed request, which left Call routing with no way in from the hub.

The phone is the only channel with configuration:

- **Inbound "Phone"** is call forwarding, the `telephony` connector.
- **Outbound "Phone voicemail"** is the same connector's other face: the IVR
  plays the voicemail prompt and offers any prompt with a keypad code. The
  binding lives on `user_app_state.voicemail` (default prompt plus a
  `digits → postId` map), edited on the Call routing screen.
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
  (Call routing could say "Forwarding on"), or it and the dropped
  `bluesky-publishing` and unbuilt `sms-invites` descriptors go. Decide when
  the next channel with real configuration appears.
- **Org settings have no home yet.** When org management is built, it lives
  with the org (`specs/organizations.md` § 11), not here.
- **Notification preferences.** The section exists so preferences have
  somewhere to land; none are designed.
- **A Plan section** arrives with billing (`specs/future/billing-stripe.md`
  § 7), as its own section rather than a row in Account.
