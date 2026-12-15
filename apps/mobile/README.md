# @vox-pop/mobile

Android-first consumer app — the **"phone + contacts replacement."** Turns most
calls into async voice messages and replaces the contacts app with a
self-grooming CRM. Two products on shared infrastructure with `apps/web`; ships
under its own brand (TBD) — **brand is a config layer, not a directory rename**
(see spec § 9).

**Spec:** [`specs/future/mobile-app.md`](../../specs/future/mobile-app.md) — the
single source of truth; the build plan is § 10. This started as the Phase-0
greenfield scaffold and is well past it — see
[What is built vs. TODO](#what-is-built-vs-todo) for where the line is now.

## Stack

- **Expo Router** on **Expo CNG / prebuild** (not Expo Go — native modules).
- **op-sqlite** (JSI + FTS5) — the local-first data core.
- **AT-Proto OAuth sign-in**, web-brokered, ending in the session JWT + refresh
  token the BFF issues (`src/auth/session-store.ts`). No Firebase client SDK —
  see [Auth](#auth).
- **@tanstack/react-query** for server reads; **expo-contacts**, **lucide-react-native**.
- **NativeWind v5 / Tailwind v4** (`react-native-css`) for styling, with the
  palette **generated** from `packages/design-tokens` — see [Styling](#styling).

## Architecture (hybrid data — canonical split per category, spec § 3)

| Data | Canonical home | On device |
|---|---|---|
| Raw contacts (name/number/avatar) | **device** (`src/db`) | source of truth |
| CRM enrichment (notes/tags/label/lifecycle/score/cadence) | **BFF** `/api/v1/people/*` | mirror + offline edits |
| Audience rollup (who replied, how often, when) | **BFF** `/api/v1/people` | not mirrored — see below |
| Screening rules / allowlist | **BFF** (`apps/vox-pop-api`) | cache |
| Inbox / voicemails | **Antiphony** + BFF app-enrichment | cache |

**The split is visible in the UI, on purpose.** The first two rows are two halves
of one person, so the **Relationships** tab renders both: the audience rollup from
the BFF, named by the device address book wherever the two resolve to the same
human. The address book itself keeps its own surface (`app/contacts/`) with the
lifecycle, the Attic and FTS search — a number you have never heard from is
allowlist material, not a relationship. The full argument is the header comment in
`src/services/people-wire.ts`.

The audience rollup is the one category with **no local table**: `GET /people`
recomputes the whole roster with no cursor and no `since`, so a mirror could only
ever be replaced wholesale — which is what React Query's in-memory cache already
does. It gets one when the bulk list/delta endpoint (spec § 7 item 2) lands.

The device runs a unified **op-sqlite** DB (`src/db/schema.ts`) with an **outbox**
(`src/sync/outbox.ts`) for offline writes and a **pull/reconcile** engine
(`src/sync/engine.ts`, per-field last-write-wins). Everything talks to the **BFF**
(`src/lib/api-client.ts`) and the **telephony service** (`src/lib/telephony-client.ts`).

## Layout

```
app/                       # expo-router routes
  _layout.tsx              # provider stack + root navigator
  index.tsx                # auth gate → tabs | login
  login.tsx                # phone-verification (two-step SMS) + __DEV__ dev login
  (tabs)/                  # Inbox · Prompts · Relationships
  people/[uid].tsx         # person detail — CRM notes/tags/label, activity, merge
  contacts/index.tsx       # the device address book (pushed from Relationships)
  contacts/[id].tsx        # contact detail + lifecycle (Attic)
  replies/[id].tsx         # voicemail detail — playback, transcript, actions
  settings.tsx             # settings hub — rows from the shared descriptor registry
  settings/[segment].tsx   # one section per segment (profile · calls · account)
src/
  db/                      # op-sqlite schema, client, typed rows (§ 4)
  sync/                    # outbox + reconcile engine (§ 3)
  services/                # contacts (device) · people + screening (BFF)
                           #   inbox (Antiphony) · profile + voicemail + push (BFF)
                           #   call-forwarding (telephony)
  lib/                     # api-client (BFF) · telephony-client · envelope
                           #   format · prompt-share (device half of the
                           #   shared link builders)
  config/                  # app.ts (BFF/web/public hosts) · dev.ts (dev-login)
  auth/                    # session store · AT-Proto OAuth handoff · dev-login
  providers/               # DB init + React Query + auth
  components/              # shared primitives (see Primitives below)
  hooks/                   # use-theme-colors · …
  tw/                      # className-enabled RN primitives (useCssElement)
  styles/                  # global.css + tokens.css (GENERATED)
  theme.generated.ts       # hex palette for JS colour props (GENERATED)
scripts/
  generate-theme.mjs       # design-tokens -> tokens.css + theme.generated.ts
  theme-tokens.mjs         # its pure helpers, split out to be testable
eslint.config.mjs          # the import firewall (see below)
vitest.config.ts           # pure-module tests (node)
vitest.screens.config.ts   # screen tests (jsdom + react-native-web) — see Testing
```

## Styling

NativeWind v5 on Tailwind v4 (CSS-first — there is no `tailwind.config.js`).

**Import primitives from `@/tw`, not `react-native`.** Metro runs with
`globalClassNamePolyfill: false`, so `className` is not patched onto every
react-native export; components opt in via `useCssElement` in `src/tw/index.tsx`.
A plain `react-native` `<View>` will silently ignore `className`.

```tsx
import { View, Text } from '@/tw';

<View className="flex-1 bg-background p-4">
  <Text className="text-lg font-semibold text-foreground">Replies</Text>
</View>
```

**The palette is generated — never hand-edit it.** `packages/design-tokens` is
the single source of truth for every colour in the product.
`scripts/generate-theme.mjs` reads it and writes two committed files:

| File | Purpose |
|---|---|
| `src/styles/tokens.css` | `:root` + `.dark` variables and a Tailwind `@theme` block. This is what makes class names lifted verbatim from `apps/web` — `bg-primary`, `text-muted-foreground`, `border-border` — resolve here unchanged. |
| `src/theme.generated.ts` | The same values as hex, for props that take a JS colour rather than a class (`tabBarActiveTintColor`, lucide `color`, `placeholderTextColor`). Read it through **`useThemeColors()`** (`src/hooks/use-theme-colors.ts`) — it narrows RN's `ColorSchemeName`, which includes `'unspecified'`. |

```bash
npm run theme -w @vox-pop/mobile        # regenerate after a token change
npm run theme:check -w @vox-pop/mobile  # CI: fails if the committed files are stale
```

This replaced a hand-maintained `src/theme.ts` that had already drifted from the
web palette. Change a colour in `packages/design-tokens`, re-run the generator,
commit both files.

**Dark mode follows the OS** (`userInterfaceStyle: "automatic"`). Note that the
generated `tokens.css` expresses the dark palette as
`@media (prefers-color-scheme: dark) { :root { … } }` and **not** as web's
`.dark { … }`: react-native-css only lifts dark root variables out of the media
query or `.dark:root`, and a bare `.dark` block compiles to nothing at all —
silently. `useThemeColors()` reads the same OS signal, so the CSS and JS halves
of the palette flip together.

> **`lightningcss` is pinned to 1.30.1 in the ROOT `package.json`.** It is not a
> stray dependency — react-native-css compiles CSS through lightningcss's
> visitor API and its visitor is written against the 1.30.x shapes. On 1.33.0
> every `font-family: var(…)` and every `@property` rule fails to deserialize,
> which means Tailwind's preflight and most of its utilities. See the
> `//lightningcss` note in that file for why neither `overrides` nor a pin in
> this workspace does the job.

## Import firewall

`tsconfig.json` maps `@vox-pop/bff-client/*`, `@vox-pop/web-auth/*` and
`@vox-pop/ui/*` so mobile can **source-import the pure, platform-agnostic
halves** of those packages instead of re-deriving them. That's the whole point:
the Zod view adapters track Antiphony's wire shape, and a hand-rolled copy drifts
the moment the platform moves.

But TypeScript path mapping cannot expose one file and hide its sibling, and the
*other* half of each package is written for a browser running Next.js — Firebase
**JS** SDK, `next/*`, `firebase-admin`, the DOM. Those typecheck fine and then
fail in Hermes, or worse, quietly pull a whole second auth client into the
bundle.

So `eslint.config.mjs` enforces the boundary. **A path mapping in tsconfig is not
permission to import anything under it.** This is the allowlist:

| Importable | What it gives you |
|---|---|
| `@vox-pop/bff-client/bff-reads`, `.../antiphony-view-adapter` | BFF wire shapes → `PromptView`/`ReplyView`. Pure Zod. |
| `@vox-pop/shared/types/*` (and `shared/types/*`) | The record/view/audio/blob schemas. Pure Zod. |
| `@vox-pop/web-auth/ports/auth-port` | `AuthState`/`AuthError`/`Result`. Zod only. |
| `@vox-pop/web-auth/lib/phone-format`, `.../lib/auth/auth-error-messages` | Pure formatters. |
| `@vox-pop/ui/lib/utils/get-initials`, `.../format-relative` | Pure leaves — **not** the barrel, and not `lib/utils.ts` (that's `cn()`, which drags clsx + tailwind-merge). |

Everything else in those packages is denied, along with `firebase/*`,
`firebase-admin`, `@react-native-firebase/auth` and `next/*`. Each ban carries a
message naming the mobile replacement, so the error tells you where to go instead
of just saying no. The `@react-native-firebase/auth` ban is identity phase 4's:
the session lives in `src/auth/session-store.ts`, and a reintroduced Firebase
auth client would be a second session nothing on the server accepts.

A second rule bans `View`/`Text`/`ScrollView`/`Pressable`/`TextInput`/
`TouchableHighlight` from `react-native` outside `src/tw` — see [Styling](#styling)
for why a `className` on react-native's own primitives silently does nothing. The
rest of react-native (`FlatList`, `ActivityIndicator`, `StyleSheet`, `Modal`, …)
imports normally.

> Flat config **replaces** a rule's options rather than merging them, so the
> block that adds the react-native ban restates the package bans too — they're
> module constants for exactly that reason. Listing only the new entry would
> switch the package firewall off for every file under `app/` and `src/`, which
> is to say everywhere it matters.

## Primitives

`src/components/` is the shared inventory the tab screens are built from. It is
a **rebuild** of `packages/ui` and the `apps/web` layout primitives, not an
import of them — that package is a DOM component library (Radix, framer-motion,
`sonner`), and the firewall above blocks its barrel for good reason. What ports
is the layout, the token choices, and the prop contract, so a class list lifted
off an `apps/web` component lands on the same colours here.

| Mobile | Source | What changed |
|---|---|---|
| `DashboardListRow` | `apps/web/.../layout/DashboardListRow.tsx` | **The most reused primitive** — every row on all three tabs. Dropped `role="button"`/`tabIndex`/Enter-Space (a `Pressable` carries all three) and the ArrowUp/Down sibling traversal; `hover:` → `active:`. |
| `PanelHeader` · `PanelSearchInput` · `ListControls` | the matching `apps/web/.../layout/` files | No `sticky`/`backdrop-blur`; no `font-heading` (mobile ships no font binaries); search collapses the title at phone widths; the visible `<label>` on each control becomes an `accessibilityLabel`. |
| `Button` · `Input` · `Textarea` · `Label` · `Badge` · `StatusBadge` · `Avatar` · `Separator` · `Progress` · `StepProgressBar` · `Skeleton` · `EmptyState` | `packages/ui/src/components/ui/` | Radix and `cva` dropped; variants are plain `Record<Variant, string>` maps. See the two structural notes below. |
| `ActionSheet` | replaces `dropdown-menu` | A dropdown anchors a panel to the control that opened it — a pointer idiom that on a phone opens *underneath the thumb*. Same items, arriving from the bottom edge. No anchor or placement props. |
| `SheetPicker` | replaces `select` | Trigger keeps its shape; the listbox becomes an `ActionSheet` with the selection checked. `value`/`onChange`/`options` unchanged, so `config/dashboard-controls.ts` copies across. |
| `Toast` | replaces `sonner` | API is `toast.success`/`toast.error` so the web mutation hooks port verbatim. |
| `NotesField` · `DisplayNameField` · `TagsField` | `apps/web/.../dashboard/` | The autosave contract ports intact (debounce, unmount flush, failed-save stays pending) because each part of it exists to stop an edit being lost — and on a phone the thing that unmounts a field is navigating away, mid-edit. `NotesField` serves both the voicemail and the person screen; `DisplayNameField` commits on blur/return rather than a timer, so a name is not written three times as it is typed. |

**Skipped** per the plan: `sidebar`, `accordion`, `tabs`, `tooltip`, `form`,
`slider`, `CountryCodeSelect`, `Illustrations`. `dialog`/`sheet` are Expo Router
`presentation: 'modal'` routes, not components.

**Playback uses the Dot.** `src/components/AudioDot.tsx` (wrapped by
`src/components/AudioPlayer.tsx`) is the native counterpart of web's
`AudioDot`/`ListenDot`, built on `expo-audio` + `react-native-svg` +
`react-native-reanimated`, with pure geometry and rotary-angle math in
`src/lib/dot-geometry.ts` so a rotary scrub pad can attach later without a
rewrite. `@vox-pop/brand-ui` stays firewalled because it is DOM/framer-motion.
See `docs/tech-debt.md` § *Dot playback dropped seek, speed, and elapsed time*.

Two things bite when porting a web component here, both of which the files
above already account for:

- **Text colour does not inherit through a `View`.** Only through a nested
  `<Text>`. So variants split into a container half and a text half, and
  components that render a label take `textClassName` as well as `className` —
  a caller passing `text-*` in `className` alone would be styling the wrapper.
- **`className` must be a string.** react-native-css reads it only when
  `typeof source === "string"`, so `Pressable`'s `({ pressed }) => …` callback
  form silently applies *nothing*. Press states use the `active:` variant,
  which the library compiles to its own press tracking.

`cn()` lives at `src/lib/cn.ts` rather than being imported — `@vox-pop/ui/lib/utils`
is banned, and it is three lines. It is also **load-bearing rather than
cosmetic on native**: react-native-css resolves competing declarations by CSS
specificity and breaks ties on *stylesheet* order, not on the order names
appear in the `className` string. Without collapsing conflicts first, whether a
caller's `p-4` beats a base `p-8` depends on the order Tailwind emitted them.

## Tests

```bash
npm run test -w @vox-pop/mobile
```

**vitest, scoped to pure modules** — not jest-expo. Every other workspace here
uses vitest and root `npm test` is `--workspaces --if-present`, so this suite
joined CI with no workflow change.

The honest limit: vitest can't render React Native without a `react-native`
transform, so anything importing `react-native`, `expo-*` or `op-sqlite` is out
of reach. Component and screen tests need `@testing-library/react-native` plus a
preset — a deliberate second runner, not something to bolt on here.

What that still covers is the code most worth covering: the envelope unwrapper
(the single point every BFF response passes through, where a wrong answer renders
as an empty screen rather than an error), the formatters, and the theme
generator's HSL→hex math. That last one pairs with `theme:check`: the check
catches a *stale* generated palette, and the test catches a *wrong* one — a
broken generator would regenerate the same bad hex forever and diff clean.

## What is built vs. TODO

**Built:** the CNG build config, the op-sqlite schema + FTS5 + migration runner,
the outbox and the sync engine (flush *and* pull), the BFF/telephony HTTP
clients, AT-Proto sign-in, all three tabs, the local-contacts service (list /
search-including-Attic / lifecycle), voicemail playback and download, the
recording composer, push notifications, all three settings sections, and prompt
sharing.

**Also built:** the sync engine's `screening` flush branch (PATCH-then-POST with
local→server id re-keying), the screening allowlist UI at `/settings/screening`
(reached from Call routing; add / flip allow↔screen / delete, time-boxed
exceptions, offline via the outbox), and the `expo-contacts` import behind the
address book's **Import** button (`services/contact-import.ts`; the dedupe and
never-overwrite rules are in the tested `lib/contact-import.ts`, and numbers are
put in E.164 by `lib/phone.ts`). The contacts permission strings in `app.json` say
only what this does today — names on voicemails, contacts stay on the phone — and
need updating when hashing or allowlist seeding ships. Changing them needs a
fresh `npm run prebuild`.

**Address-book actions.** Long-press a contact row for its secondary actions:
send to the Attic (or restore), and *Always ring through* / *Send calls to
voicemail* for that number (`screening.setActionForNumber` — one rule per number,
updated in place). Swipe-to-archive is not built: it needs a
`GestureHandlerRootView` at the app root that nothing mounts today, and a gesture
is not something to ship unverified.

**Not yet wired (see spec § 10):** on-device **hashing** of numbers
(`contacts.phone_hash` stays null — it belongs with the Phase 2 discovery
`importContacts` RPC that consumes it), and `libphonenumber`-grade parsing:
`lib/phone.ts` handles `+`, `00` and the home calling code and returns null for
anything else, so an import defaults to US/Canada national numbers.

**Relationships.** The tab reads the BFF's audience rollup (`GET /people` +
`/people/merge-map`), with per-person notes, tags, the viewer's own label, an
activity timeline over `inbox_cache`, and identity merge — the first consumer of
`/people/merge-map` and `/people/{uid}/merge` on either surface. Its three CRM
writes are the **outbox's first real users**, which is what put the
`crm_enrichment` flush branch in `src/sync/engine.ts`: writes land in
`crm_enrichment_mirror` immediately, queue, and flush on the next write or
foreground (`src/hooks/use-outbox-flush.ts`). So an edit made offline survives
being backgrounded, and the save indicator saying "Saved" with no signal is
telling the truth — the edit is durable, and delivery is the queue's problem.

**Push notifications are wired** — permission, registration, foreground and tap
handling, and the Account toggle. See [Push notifications](#push-notifications).

**Noise removal and captions.** The composer offers *Remove background noise*
(`audio.voice-isolation`, Creator Pro) to accounts whose profile says
`creator_pro`, and `FeatureUpsell` in its place to everyone else; the copy is
`FEATURE_UPSELL_COPY` in `@vox-pop/shared`, the same strings web renders. The
tier read is copy, not the gate — `POST /prompts` refuses `processing.denoise`
with `TIER_REQUIRED`, which the composer turns back into the upsell and lets the
next press publish without it (`isDenoiseRefusal` in `lib/create-prompt-flow.ts`).
The upsell has no link to buy: store rules restrict steering to outside
purchases, and there is no in-app purchase yet. The prompt screen's Captions
section asks for a transcript on prompts recorded before transcription was
automatic (`POST /prompts/{postId}/transcribe`), and `usePrompts` re-reads the
list while one is pending. The share video itself is not on mobile; it is to be
rendered server-side (`specs/future/social-video-revival.md` § 6.1).

**Prompt sharing.** `SharePromptSheet` is the port of apps/web's
`SharePromptDialog`: the same three affordances (share link, copy link, copy
embed snippet) arriving as an `ActionSheet` rather than a modal with a readonly
input, which is a pointer idiom. It is reachable from a prompt row, from the
greeting card, and straight out of the composer — `/prompts/new` replaces to
`/(tabs)/prompts?share=<postId>` on a successful publish, mirroring web's
`?share=1&promptId=`. Every string in it comes from
`@vox-pop/shared/types/prompt-share`, which apps/web reads too, so a link shared
from the phone and one shared from the dashboard are identical; only
`navigator.share`-vs-`Share` and `navigator.clipboard`-vs-`expo-clipboard` live
in `src/lib/prompt-share.ts`.

**Unlisted prompts: not on mobile yet.** On web a creator can publish a prompt
unlisted (the composer's *Show on my profile* box, sent as
`visibility: "unlisted"` on `POST /prompts`) and flip it later
(`PATCH /prompts/{postId}/visibility`); see
`docs/decisions/unlisted-prompts.md`. The phone has neither: its composer
publishes every prompt listed, and the prompt screen has no toggle or badge. The
wire already carries `visibility` on every prompt read, and nothing here parses
strictly, so the field is ignored until the UI reads it. To build: the same
checkbox in `app/prompts/new.tsx` (ticked by default), a toggle and an
*Unlisted* badge on the prompt screen, and "Unlisted link" in
`SharePromptSheet`.

**Settings.** The hub and `/settings/{segment}` routing are live, driven by
`SETTINGS_SECTIONS` in `@vox-pop/shared/types/settings` — the same registry
apps/web renders, so a deep link written for one platform resolves on the other.
The hub opens on an identity header (photo, name, handle, a link to the public
page) and sorts its rows into the registry's groups: You (Public profile,
Account), Calls & replies (Phone & voicemail, Notifications) and Organizations,
shown only to a member. Public profile is fully wired (`GET`/`PATCH /users/me`, handle availability,
avatar upload). Phone & voicemail (`/settings/calls`) is wired too: the forwarding setup/verify wizard
against **apps/telephony** (`telephony-client.ts`'s first consumer), then the
voicemail-prompt readout over `GET /users/me/voicemail`, the keypad menu and the
screening allowlist, with "Answer in the app" (SIP) as a roadmap row.
Notifications is the push switch for this device. Account holds the Bluesky
identity and disconnect, the account's phone number and deletion; Organizations
lists memberships, read-only. There is no email anywhere: sign-in is AT Protocol only.

> Avatar picking uses `expo-image-picker`, which ships native code — after
> pulling this you need a fresh `npm run prebuild` + dev-client build, not just
> a Metro restart.

## Push notifications

**Expo push tokens.** The device registers an `ExponentPushToken[…]`
(`getExpoPushTokenAsync`, using the EAS project id in `app.json`'s `extra.eas`),
and the BFF sends through Expo's push service, which delivers over FCM (Android)
and APNs (iOS) with credentials stored on the Expo project. The Worker holds no
Google or Apple key. `POST /notifications/register-device` takes
`{ kind: 'expo', token }`; the web dashboard registers `{ kind: 'web', … }` for
browser Web Push through the same route. See the note at the top of
`src/services/push.ts`.

`google-services.json` and `expo-notifications` stay in the Android build — FCM
is how Android delivers, and `expo-notifications` reads its sender config from
that file. `@react-native-firebase/app` is **not** needed for that and has been
removed; if an EAS Android build fails on missing Google Services wiring, that
is the first place to look (restore the plugin, then tell us the Expo-only setup
is not enough).

| Piece | Where |
|---|---|
| Permission, token, and the three BFF calls | `src/services/push.ts` |
| Which screen a tap opens (pure, tested) | `src/services/push-payload.ts` |
| Registration sync, listeners, settings toggle | `src/hooks/use-push-notifications.ts` |
| App-wide mount (renders nothing) | `src/components/PushNotificationsGate.tsx` |
| The soft-ask before the OS prompt | `src/components/PushPrimer.tsx` |

**When the ask happens.** Never on launch: Android 13+ stops offering the
runtime prompt after two dismissals, so a speculative ask can cost the
capability permanently. The OS prompt is fired from exactly two places — a "yes"
to the soft-ask that appears the first time you *play* a voicemail, and the
Account screen's toggle. Registration itself happens on sign-in, but only when
permission is already granted.

**Sign-out deregisters this device** (`AuthContext`), before the session is
cleared — the disable route is auth-gated, so the order is load-bearing.

**Android channels.** None is declared. The BFF sends no `channelId`,
so a channel created here could never be the one a tray notification lands in;
expo-notifications' fallback channel handles delivery. Create one to match if
the server ever starts naming a channel.

## Testing

```bash
npm run test -w @vox-pop/mobile   # pure-module tests, then the screen tests
```

- **Pure modules** (`*.test.ts`, node): wire adapters, sync, libs. No React Native.
- **Screens** (`src/test/screens/*.screen.test.tsx`, `vitest.screens.config.ts`):
  render a real `app/` route with `@testing-library/react`. `react-native` is
  aliased to `react-native-web`, `@/tw` and `lucide-react-native` to stubs in
  `src/test/`, and `screen-setup.ts` mocks the native modules. Mock the app's
  data hooks per test (`vi.mock('@/hooks/…')`) and use `router` /
  `setParams` from `src/test/expo-router-stub.tsx` to assert navigation.
  Test files live under `src/`, not `app/` — expo-router would treat them as routes.
- **On a device — Maestro** (`.maestro/`, `npm run e2e -w @vox-pop/mobile`):
  the flows drive the real app, so they cover what the two above cannot —
  native audio and the mic permission, op-sqlite, navigation, layout.

  | Flow | Covers |
  |---|---|
  | `01-triage-reply.yaml` | dev sign-in → open a reply → play → reply→prompt link → archive → restore |
  | `02-record-prompt.yaml` | record (mic prompt) → title → publish → share sheet → the new prompt's performance screen |
  | `03-relationships.yaml` | Relationships tab → person detail → back |

  **In CI** they run in `.github/workflows/mobile-e2e.yml` (an Android emulator,
  a Gradle debug build, Metro and the seeded `dev:stack`) **only when asked**,
  because each run bills about 25 minutes of a private repo's Actions budget: by
  hand from the Actions tab, or on a PR labelled `mobile-e2e`. It is deliberately
  **not a required check**; see the workflow header. **By hand** you
  need an emulator or device with a debug build (`npm run android`, which has the
  `__DEV__` dev-login button), Metro running, and the seeded local stack
  (`npm run dev:stack` at the repo root) with `EXPO_PUBLIC_DEV_LOGIN=true` in `.env`. Install the CLI from
  <https://maestro.mobile.dev>. Flows assume the seed data in
  `apps/vox-pop-api/scripts/seed-dev.ts` (devtester, Jane's replies);
  `02` creates a prompt on every run, so use a disposable database. Selectors
  are `testID`s (`id:`) wherever one exists — the tab bar has `tab-inbox`,
  `tab-prompts`, `tab-relationships` for exactly this reason — and visible text
  otherwise, so a copy change can break a flow.
- **Not covered by anything:** className styling in isolation, and any visual
  regression.

## Running against the local stack

```bash
npm run dev:stack               # from the repo root — migrate + seed + BFF + web
```

Then in `apps/mobile/.env`:

```
EXPO_PUBLIC_API_URL=http://192.168.1.10:8091
EXPO_PUBLIC_WEB_URL=http://192.168.1.10:3000
EXPO_PUBLIC_DEV_LOGIN=true
# Only needed for /settings/calls. `dev:stack` runs apps/telephony on :8092.
# Setup works locally; the verification call needs real Twilio credentials.
EXPO_PUBLIC_TELEPHONY_URL=http://192.168.1.10:8092
```

**Use the LAN IP, not `localhost`.** On a phone `localhost` is the phone's own
loopback. (RNFirebase remaps `localhost` → `10.0.2.2` for the Android emulator
automatically; nothing remaps it for our own `fetch` calls, which is why the LAN
IP is the value that works everywhere.)

That reveals a **Dev login** button on the sign-in screen. It POSTs to apps/web's
`/api/auth/dev-login`, which returns a `sessionToken` in the response body, and
signs in as the seeded `devtester` (uid `dev-test-user-001`) — the same user
`seed-dev-data.mjs` hangs the prompt and reply fixtures off. Combined with
`VOXPOP_ANTIPHONY_STUB=true` in `dev:stack`, the app is in front of real seeded
data without standing up the tunnel the AT-Proto OAuth callback needs.

`EXPO_PUBLIC_DEV_LOGIN` is only a statement about the *stack*: the route 404s
unless apps/web is running in development with `NEXT_PUBLIC_DEV_LOGIN=true`, so
the flag stops the app offering
a button that cannot work. There is no client-side emulator wiring left — the
credential is the same JWT pair the real flow ends with, signed by whichever BFF
the app is pointed at. (Before identity phase 4 the route minted an
emulator-signed Firebase custom token, which is why `src/config/dev.ts` used to
derive an Auth-emulator address.)

One honest difference: dev-login goes through `completeServerLogin`, which asks
for a `browser` client, so a dev session's refresh family lives 5 days rather
than the 30 a real mobile login gets. That is the right way round for a
shortcut — nothing here should be longer-lived than production.

The button is behind `__DEV__`, a Metro build-time constant, so the branch and
its `devLogin` import are eliminated from a production bundle.

## Auth

**AT-Proto OAuth is the only sign-in method**, and it is web-brokered: apps/web
owns the OAuth client (its origin is what the PDS validates against
`client-metadata.json`), the device drives consent through `expo-web-browser`,
and the callback deep-links back a one-time code that `POST
/api/v1/atproto/exchange-code` redeems for a session. The `verifier` — generated
on-device, sent only over TLS, never in the deep link — is what stops another app
that registered the `voxpop://` scheme from spending an intercepted code.

What the app holds afterwards is a **session JWT plus a refresh token** — the
same credential pair apps/web carries, and the same one apps/public gets at the
responder tier. Both live in `src/auth/session-store.ts`; `api-client` and
`telephony-client` read the access token from there for the bearer, and **no
component ever builds an `Authorization` header**.

The refresh *family* lives 30 days idle for a native client, against apps/web's
5. That is a property of the device, not of what the holder may do — the app is
a `creator` like the browser is — and it exists because re-signing in on a
handset means the whole web-brokered AT Protocol ceremony through an in-app
browser. See `SessionClient` in `@vox-pop/shared`.

There is **no Firebase client SDK** in this app (identity phase 4). It used to be
the session — the OAuth handoff ended in `signInWithCustomToken` and every
request carried a Firebase ID token. `@react-native-firebase/auth` is now banned
by the import firewall, and `@react-native-firebase/app` is gone too (push goes
through Expo; `google-services.json` is still read by `expo-notifications`). Rationale
and the phased plan: [`docs/mobile-identity-cutover.md`](../../docs/mobile-identity-cutover.md).

A **401 is not terminal**: the store renews through
`POST /api/v1/auth/session/refresh`, single-flighted so a resume burst spends
one refresh token rather than several — concurrent redemptions of one token are
read as theft by the BFF's reuse detection, which revokes the whole family. When
renewal itself fails the session is dead, the clients clear it, and
`AuthProvider` routes back to the login screen.

Sign-out calls `POST /api/v1/auth/session/revoke` with the refresh token, which
kills the family: with it gone, the 15-minute access token is the longest
anything can survive. (The `POST /auth/otp/revoke` this used to call destroyed an
opaque `vps_` record and is gone along with that credential.)

## Develop

```bash
cp .env.example .env            # fill BFF/web/telephony hosts
npm install                     # from the repo root (workspace install)
npx expo install --fix -w @vox-pop/mobile   # reconcile native dep versions to the SDK
npm run prebuild -w @vox-pop/mobile         # generate the native project (CNG)
npm run android  -w @vox-pop/mobile         # build + run on a device/emulator
npm run typecheck -w @vox-pop/mobile
npm run lint -w @vox-pop/mobile             # incl. the import firewall
npm run test -w @vox-pop/mobile
```

> **Android only.** `prebuild` passes `-p android` deliberately. The
> `@react-native-firebase/app` config plugin hard-fails the iOS mod without an
> `expo.ios.googleServicesFile` + a checked-in `GoogleService-Info.plist`, and
> neither exists — the product premise (call screening, conditional forwarding)
> is Android-only anyway. `app.json` keeps its `ios` block so adding the plist
> is the only step needed if that ever changes.

> Native call interception (`CallScreeningService`, the Truecaller-shaped mode)
> is **Phase 2, design-only** (spec § 2). Phase 1 diverts only *missed* calls via
> carrier conditional forwarding — no native module required.
