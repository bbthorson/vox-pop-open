# @vox-pop/mobile

Android-first consumer app — the **"phone + contacts replacement."** Turns most
calls into async voice messages and replaces the contacts app with a
self-grooming CRM. Two products on shared infrastructure with `apps/web`; ships
under its own brand (TBD) — **brand is a config layer, not a directory rename**
(see spec § 9).

**Spec:** [`specs/future/mobile-app.md`](../../specs/future/mobile-app.md) — the
single source of truth. This directory is the **Phase-0 greenfield scaffold** of
the build plan in § 10.

## Stack

- **Expo Router** on **Expo CNG / prebuild** (not Expo Go — native modules).
- **op-sqlite** (JSI + FTS5) — the local-first data core.
- **Firebase phone auth** (`@react-native-firebase/auth`).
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
  lib/                     # api-client (BFF) · telephony-client · envelope · format
  config/                  # dev.ts (emulator + dev-login wiring)
  auth/                    # Firebase phone-auth context · dev-login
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
vitest.config.ts           # pure-module tests only (see below)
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

`tsconfig.json` maps `@vox-pop/web-api/*`, `@vox-pop/web-auth/*` and
`@vox-pop/ui/*` so mobile can **source-import the pure, platform-agnostic
halves** of those packages instead of re-deriving them. That's the whole point:
the Zod view adapters track Antiphony's wire shape, and a hand-rolled copy drifts
the moment the platform moves.

But TypeScript path mapping cannot expose one file and hide its sibling, and the
*other* half of each package is written for a browser running Next.js — Firebase
**JS** SDK, `next/*`, `firebase-admin`, the DOM. Those typecheck fine and then
fail in Hermes, or worse, quietly pull the whole Firebase JS SDK into a bundle
that already ships `@react-native-firebase` — two auth clients that don't share a
session.

So `eslint.config.mjs` enforces the boundary. **A path mapping in tsconfig is not
permission to import anything under it.** This is the allowlist:

| Importable | What it gives you |
|---|---|
| `@vox-pop/web-api/bff-reads`, `.../antiphony-view-adapter` | BFF wire shapes → `PromptView`/`ReplyView`. Pure Zod. |
| `@vox-pop/shared/types/*` (and `shared/types/*`) | The record/view/audio/blob schemas. Pure Zod. |
| `@vox-pop/web-auth/ports/auth-port` | `AuthState`/`AuthError`/`Result`. Zod only. |
| `@vox-pop/web-auth/lib/phone-format`, `.../lib/auth/auth-error-messages` | Pure formatters. |
| `@vox-pop/ui/lib/utils/get-initials`, `.../format-relative` | Pure leaves — **not** the barrel, and not `lib/utils.ts` (that's `cn()`, which drags clsx + tailwind-merge). |

Everything else in those packages is denied, along with `firebase/*`,
`firebase-admin`, and `next/*`. Each ban carries a message naming the mobile
replacement, so the error tells you where to go instead of just saying no.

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

## What is scaffolded vs. TODO

**Scaffolded (this round):** workspace + CNG build config, op-sqlite schema +
FTS5 + migration runner, outbox + sync-engine skeleton, BFF/telephony HTTP
clients, phone-auth context, the tab shell, and a working local-contacts service
(list / search-including-Attic / lifecycle).

**Not yet wired (Phase 0/1 — see spec § 10):** the sync engine's **pull** body
and its `screening` flush branch (both landmarked with their backends),
`expo-contacts` import + on-device normalize/hash, the screening allowlist UI, and
the recording half of the audio keepers (`PlaybackWaveform`, `AudioWaveform`,
`RecordingFlow`, `useAudioRecorder`). (Call forwarding and the voicemail readout
landed with the settings screens below; `AudioPlayer` landed with the inbox.)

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

**Settings.** The hub and `/settings/{segment}` routing are live, driven by
`SETTINGS_SECTIONS` in `@vox-pop/shared/types/settings` — the same registry
apps/web renders, so a deep link written for one platform resolves on the other.
Public profile is fully wired (`GET`/`PATCH /users/me`, handle availability,
avatar upload). Call routing is wired too: the voicemail-prompt readout over
`GET /users/me/voicemail`, and the forwarding setup/verify wizard against
**apps/telephony** (`telephony-client.ts`'s first consumer). Account & security
still renders its descriptor items with a "Soon" marker on the unbuilt ones
until its controls land.

> Avatar picking uses `expo-image-picker`, which ships native code — after
> pulling this you need a fresh `npm run prebuild` + dev-client build, not just
> a Metro restart.

## Push notifications

**No prebuild.** `expo-notifications` was already a dependency and already in
`app.json`'s `plugins`, so its `FirebaseMessagingService` and its
`POST_NOTIFICATIONS` declaration are already in the installed build. Nothing in
`app.json`, `plugins/`, or `google-services.json` changed — this is a JS-only
slice, and a Metro reload picks it all up.

**Native FCM tokens, not Expo push tokens.** The BFF hands its stored tokens to
`admin.messaging().sendEachForMulticast()`, which only speaks FCM registration
tokens, so the client uses `getDevicePushTokenAsync()`. An Expo push token would
be *accepted* by `POST /notifications/register-token` (the schema is just a
bounded string) and then fail at every send, which the BFF answers by pruning
the token — a toggle that turns itself off days later. See the long note in
`src/services/push.ts`, which also covers why `@react-native-firebase/messaging`
is not the answer here.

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

**Sign-out deregisters this device** (`AuthContext`), before Firebase drops the
session — the disable route is auth-gated, so the order is load-bearing.

**Android channels.** None is declared. The BFF sends no `android_channel_id`,
so a channel created here could never be the one a tray notification lands in;
expo-notifications' fallback channel handles delivery. Create one to match if
the server ever starts naming a channel.

## Running against the local stack

```bash
npm run dev:stack               # from the repo root — emulators + seed + BFF + web
```

Then in `apps/mobile/.env`:

```
EXPO_PUBLIC_API_URL=http://192.168.1.10:8091
EXPO_PUBLIC_WEB_URL=http://192.168.1.10:3000
EXPO_PUBLIC_USE_FIREBASE_EMULATOR=true
# Only needed for /settings/calls — `dev:stack` does not start apps/telephony,
# and the forwarding wizard places real Twilio calls, so point this at a running
# telephony service (or leave it unset and expect the wizard to fail to load).
EXPO_PUBLIC_TELEPHONY_URL=http://192.168.1.10:8081
```

**Use the LAN IP, not `localhost`.** On a phone `localhost` is the phone's own
loopback. (RNFirebase remaps `localhost` → `10.0.2.2` for the Android emulator
automatically; nothing remaps it for our own `fetch` calls, which is why the LAN
IP is the value that works everywhere.)

That reveals a **Dev login** button on the sign-in screen. It POSTs to apps/web's
`/api/auth/dev-login`, which returns a Firebase `customToken` in the response
body, and signs in as the seeded `devtester` (uid `dev-test-user-001`) — the same
user `seed-dev-data.mjs` hangs the prompt and reply fixtures off. Combined with
`VOXPOP_ANTIPHONY_STUB=true` in `dev:stack`, the app is in front of real seeded
data without any of the Phase-2 AT-Proto OAuth flow existing yet, which is the
point: it stops the riskiest phase from blocking every other phase.

Three things have to line up, and they are one switch because the route's own
preconditions make them inseparable — dev-login 404s unless apps/web is in
development against the Auth emulator, and the token it mints is emulator-signed,
so `@react-native-firebase/auth` has to be pointed at that same emulator or the
token is rejected. `src/config/dev.ts` derives the emulator address from
`EXPO_PUBLIC_WEB_URL`'s host on :9099 rather than asking for a second address;
override with `EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` when that breaks down —
notably behind the https tunnel Phase 2's OAuth callback needs, which cannot be
derived from (`useEmulator()` only parses `http://host:port`).

The button is behind `__DEV__`, a Metro build-time constant, so the branch and
its `devLogin` import are eliminated from a production bundle.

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
