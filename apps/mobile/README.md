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
- Theme tokens ported from the web design system (`src/theme.ts`).

## Architecture (hybrid data — canonical split per category, spec § 3)

| Data | Canonical home | On device |
|---|---|---|
| Raw contacts (name/number/avatar) | **device** (`src/db`) | source of truth |
| CRM enrichment (notes/tags/lifecycle/score/cadence) | relationships service | mirror + offline edits |
| Screening rules / allowlist | **BFF** (`apps/vox-pop-api`) | cache |
| Inbox / voicemails | **Antiphony** + BFF app-enrichment | cache |

The device runs a unified **op-sqlite** DB (`src/db/schema.ts`) with an **outbox**
(`src/sync/outbox.ts`) for offline writes and a **pull/reconcile** engine
(`src/sync/engine.ts`, per-field last-write-wins). Everything talks to the **BFF**
(`src/lib/api-client.ts`) and the **telephony service** (`src/lib/telephony-client.ts`).

## Layout

```
app/                       # expo-router routes
  _layout.tsx              # provider stack + root navigator
  index.tsx                # auth gate → tabs | login
  login.tsx                # phone-verification (two-step SMS)
  (tabs)/                  # Contacts · Inbox · Settings
  contacts/[id].tsx        # contact detail + lifecycle (Attic)
src/
  db/                      # op-sqlite schema, client, typed rows (§ 4)
  sync/                    # outbox + reconcile engine (§ 3)
  services/                # contacts (device) · screening (BFF) · inbox (Antiphony)
  lib/                     # api-client (BFF) · telephony-client · envelope · format
  auth/                    # Firebase phone-auth context
  providers/               # DB init + React Query + auth
  theme.ts                 # design tokens (ported from web)
```

## What is scaffolded vs. TODO

**Scaffolded (this round):** workspace + CNG build config, op-sqlite schema +
FTS5 + migration runner, outbox + sync-engine skeleton, BFF/telephony HTTP
clients, phone-auth context, the tab shell, and a working local-contacts service
(list / search-including-Attic / lifecycle).

**Not yet wired (Phase 0/1 — see spec § 10):** the sync engine's flush/pull
bodies (landmarked with their backends), `expo-contacts` import + on-device
normalize/hash, audio playback keepers recovered from git history (`AudioPlayer`,
`PlaybackWaveform`, `useAudioPlayback`, `RecordingFlow`), call-forwarding setup,
voicemail-routing UI, and the screening/voicemail-routing setup screens.

## Develop

```bash
cp .env.example .env            # fill Firebase + BFF/telephony hosts
npm install                     # from the repo root (workspace install)
npx expo install --fix -w @vox-pop/mobile   # reconcile native dep versions to the SDK
npm run prebuild -w @vox-pop/mobile         # generate native projects (CNG)
npm run android  -w @vox-pop/mobile         # build + run on a device/emulator
npm run typecheck -w @vox-pop/mobile
```

> Native call interception (`CallScreeningService`, the Truecaller-shaped mode)
> is **Phase 2, design-only** (spec § 2). Phase 1 diverts only *missed* calls via
> carrier conditional forwarding — no native module required.
