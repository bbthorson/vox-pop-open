# Spec: Mobile App Architecture

## Overview

The mobile app (`apps/mobile/`) is built with **Expo** (React Native) using **Expo Router** for file-based navigation. It targets both iOS and Android and shares types with the web app and cloud functions via `@vox-pop/shared`.

> **Product direction (2026-06):** The mobile app is becoming a **distinct consumer product** — a
> "call-killer" that turns calls into async voice — under its own brand, on the *same* backend. The
> web app remains the business/podcaster surface. This doc describes the current app
> structure/components; the product strategy, capture phases, screening/allowlist model, contact
> sync, and codebase/hosting placement live in [`consumer-call-app.md`](./consumer-call-app.md).

## Source Status

**Closed-source, in the private monorepo.** Resolved 2026-04-23. `apps/mobile` stays alongside `apps/web` in `vox-pop-simple` through Phase 4 and beyond; it is NOT extracted into the public core repo. Long-term the mobile client's interfaces are open-sourceable, but the decision is deferred until (a) the product stabilizes and (b) the Kotlin-native-voicemail rearchitecture concludes. See [`decoupling-migration.md`](decoupling-migration.md) End State table for the per-client openness map.

## Tech Stack

- **Framework:** Expo SDK with Expo Router (file-based routing)
- **State / Data Fetching:** React Query (`@tanstack/react-query`)
- **Audio:** `expo-av` for recording and playback
- **Auth:** Firebase Auth via the AuthContext provider
- **Icons:** `lucide-react-native`
- **Shared Types:** Zod schemas from `@vox-pop/shared` (`ReplyView`, `PromptView`, etc.)

## Directory Structure

```
apps/mobile/
  app/                  # Expo Router pages (file-based routing)
    (tabs)/             # Bottom tab navigator
      _layout.tsx       # Tab bar configuration
      inbox.tsx         # Inbox tab — prompts with unread reply counts
      people.tsx        # People/contacts tab
    _layout.tsx         # Root Stack navigator + providers
    login.tsx           # Auth screen (modal)
    onboard.tsx         # Onboarding flow
    settings.tsx        # Settings screen (modal)
    new-prompt.tsx      # Create prompt screen (modal)
    prompts/[id].tsx    # Prompt detail — reply list with filters, search, recording
    replies/[id].tsx    # Reply detail — transcription, AI insights, notes
    people/[id].tsx     # Person detail — contact activity and notes
    p/[handle]/[promptId].tsx  # Public prompt deep link
  src/
    components/         # Reusable UI components
    hooks/              # Custom React hooks
    services/           # API client wrappers
    context/            # React context providers (Auth)
    lib/                # Utilities (api-client, query-client, format helpers)
    theme.ts            # Design tokens (colors, fonts, spacing, radius)
    config/             # App configuration constants
```

## Navigation

The app uses a **Stack** navigator at the root with a **Tab** navigator nested inside:

```
Stack (root _layout.tsx)
  ├── (tabs)              # headerShown: false
  │   ├── inbox           # Main inbox tab
  │   └── people          # Contacts tab
  ├── login               # Modal presentation
  ├── onboard             # Full screen, no gestures
  ├── settings            # Modal presentation
  ├── new-prompt          # Modal presentation
  ├── prompts/[id]        # Push — reply list for a prompt
  ├── replies/[id]        # Push — reply detail with AI insights
  ├── people/[id]         # Push — person/contact detail
  └── p/[handle]/[promptId]  # Deep link for public prompts
```

Navigation is wrapped in `AuthProvider` and `QueryClientProvider` at the root level. A `FloatingActionButton` overlays globally for quick recording access.

## Key Components

### Audio
- **`AudioPlayer`** — Play/pause with waveform visualization or progress bar fallback. Supports enhanced (denoised) audio URLs. Props: `uri`, `duration`, `peaks`, `onPlaybackComplete`.
- **`PlaybackWaveform`** — Horizontal bar visualization from waveform peak data. Supports tap-to-seek. Renders bars colored by playback progress.
- **`AudioWaveform`** — Real-time waveform during recording (different from PlaybackWaveform).
- **`RecordingFlow`** — Full recording UX: idle → recording → review → accept/discard.
- **`RecordButton`** — Animated record button with state-dependent appearance.

### Reply Management
- **`ReplyListItem`** — Inbox list item showing author, transcription preview, audio player, engagement score badge. Supports multi-select (long press), search highlighting, and tap-to-navigate to reply detail.
- **`InsightBadge`** — Pill badge for displaying AI insights (sentiment, energy, engagement score, tags). Supports `positive`, `negative`, `neutral`, and `default` color variants.
- **`NotesField`** — Auto-saving text field with 1-second debounce and save indicator.
- **`BulkActionBar`** — Bottom bar for bulk reply actions (mark read, archive, delete).

### Navigation & Layout
- **`FilterTabs`** — Horizontal filter pill selector (All / Unread / Archived).
- **`SearchBar`** — Text input with search icon.
- **`EmptyState`** — Centered icon + title + description for empty lists.
- **`SkeletonLoader`** — Loading placeholder skeletons.
- **`ErrorBoundary`** — Catches React errors with fallback UI.
- **`FloatingActionButton`** — Global FAB for quick actions.

## Key Hooks

- **`useAudioPlayback(uri)`** — Lazy-loading audio playback with play/pause, seek, replay, and progress tracking via `expo-av`. Handles cleanup on unmount and URI changes.
- **`useAudioRecorder()`** — Audio recording with `expo-av`, handles permissions and produces a local file URI.
- **`useReplyStatus()`** — React Query mutation for changing reply status (archive, delete, restore).
- **`useBulkActions()`** — Multi-select state management and bulk action execution.
- **`useDebounce(value, delay)`** — Generic debounce hook.

## Services (API Layer)

All services use `apiClient` (from `src/lib/api-client.ts`) which handles auth token injection automatically. Services are thin wrappers around REST endpoints:

- **`replyService`** — Inbox fetch, create reply, mark read, update status, bulk actions, search, update notes.
- **`prompts`** — CRUD for prompts.
- **`people`** — Get person's replies and notes, update notes/tags.
- **`users`** — Profile fetch and update.
- **`storage`** — Audio file upload to Firebase Storage.
- **`notifications`** — FCM token registration.

## Screens

### Inbox Tab (`(tabs)/inbox.tsx`)
Lists prompts the user has created, each showing unread reply count. Tapping a prompt navigates to `prompts/[id]`.

### Prompt Detail (`prompts/[id].tsx`)
Shows all replies for a prompt with:
- Filter tabs (All / Unread / Archived)
- Search bar with debounced text search across transcriptions and author names
- Reply list with `ReplyListItem` — tap navigates to `replies/[id]`
- Multi-select via long press for bulk actions
- Share button for prompt URL
- Reply recording modal (FAB → record → upload → submit)

### Reply Detail (`replies/[id].tsx`)
Full detail view for a single reply, loaded from React Query cache:
- **Header:** Author avatar, name, handle, date
- **Audio Player:** Enhanced audio URL with waveform visualization (falls back to original audio and progress bar)
- **Transcription:** Full text (or pending/unavailable placeholder)
- **AI Insights:** Sentiment, energy level, engagement score badges (only when `aiStatus === 'complete'`)
- **Tags:** AI-generated label badges
- **Summary:** AI-generated summary text
- **Notes:** Auto-saving notes field via `replyService.updateNotes`

### People Tab (`(tabs)/people.tsx`)
Contact list of people who have replied to the user's prompts.

### Person Detail (`people/[id].tsx`)
Contact profile showing:
- Avatar, handle, stats (total replies, first contact date, last active)
- Private notes field
- Activity: replies grouped by prompt with audio playback

## Feature Parity with Web

The mobile app covers the core web dashboard features:

| Feature | Web | Mobile |
|---------|-----|--------|
| Inbox with reply list | Yes | Yes |
| Audio playback | Yes | Yes |
| Waveform visualization | Yes | Yes |
| Enhanced (denoised) audio | Yes | Yes |
| Transcription display | Yes | Yes |
| AI insights (sentiment, energy, score) | Yes | Yes |
| AI tags and summary | Yes | Yes |
| Reply notes | Yes | Yes |
| Multi-select / bulk actions | Yes | Yes |
| Search replies | Yes | Yes |
| Record & send replies | Yes | Yes |
| People / contacts | Yes | Yes |
| Push notifications | Yes | Yes (FCM) |
| Prompt creation | Yes | Yes |
| Prompt sharing | Yes | Yes (native share sheet) |

## Design Tokens

The app uses a centralized theme (`src/theme.ts`) with:
- **Colors:** `primary` (#F65831), `secondary` (#F7F5F3), `foreground`, `mutedForeground`, `border`, `borderLight`, `destructive`, etc.
- **Fonts:** Size scale from `xs` to `3xl`
- **Spacing:** `xs`, `sm`, `md`, `lg`, `xl`
- **Radius:** `sm`, `md`, `lg`, `xl`, `full`

These mirror the web design system for visual consistency.
