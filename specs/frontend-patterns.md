---
status: active
last_validated: 2026-12-23
---

# Frontend Patterns

## Dual-Register Styling

There are two visual registers. **Workspace** is the dashboard, auth and settings: all of `apps/web`. **Editorial** is the creator's public pages: `apps/public` and the embed. The tokens for both live in `packages/design-tokens/src/tokens.css`; Editorial is a scoped overlay applied with the `.theme-editorial` class.

### How the scope is applied

`.theme-editorial` overrides a narrow slice of CSS variables for everything inside it, so components consume a token and never branch on register. `apps/public` sets it in `apps/public/src/layouts/RootLayout.astro` and `apps/public/src/components/layout/PublicShell.tsx`; the embed sets it in `apps/embed/src/App.tsx`.

`apps/web` never sets it on a page. The one exception is the card body in `apps/web/src/components/features/user/ProfilePreview.tsx`, which previews the creator's public page.

### Rules

- Never mix the two on a page, apart from that preview. If a route is ambiguous, decide the register first.
- Consumers reference tokens (`bg-background`, `text-ink-strong`, `border-rule`) — not hex values or raw HSL.
- For authoring details (tokens, typography, dot vocabulary) see `specs/design-system-public.md`.

## Server-Side Hydration Pattern

Dashboard pages use server components to fetch data and hydrate React Query cache, avoiding client-side loading spinners:

```typescript
// In page.tsx (Server Component)
const queryClient = new QueryClient();
const data = await serverProxy.prompts.getPromptsForUser(userId);
queryClient.setQueryData(['query-key'], data);

return (
  <HydrationBoundary state={dehydrate(queryClient)}>
    <ClientComponent />  {/* reads from pre-populated cache */}
  </HydrationBoundary>
);
```

**Cache key alignment:** Hydration keys must match the client-side `useQuery` keys exactly. The dashboard uses:
- `['people-list', currentOrg ?? null]` — people list
- `['prompt', promptId]` — single prompt
- `['replies', promptId, showArchived]` — replies for a prompt (note the `showArchived` boolean)
- `['prompts', searchQuery]`, or `['prompts', searchQuery, orgId]` in an org context — infinite query, seeded with an empty `searchQuery`. One "page" holds every prompt, because the tab sorts, searches and filters client-side
- `['replies-feed', replyFeedFilterKey(filters)]` — the Inbox. Build the key with the helper in `apps/web/src/hooks/reply-feed-key.ts`, which both server and client import
- `['reply', replyId]` — a deep-linked reply that isn't on the first feed page

The dashboard page (`apps/web/src/app/(dashboard)/page.tsx`) seeds all of these.

### Authenticated data hooks: `useAuthedQuery` / `useAuthedInfiniteQuery`

Dashboard data hooks (`use-reply-feed`, `use-reply-search`,
`use-dashboard-data`, `use-badge-counts`, `PeoplePageClient` and others) fetch through the shared wrappers in
`apps/web/src/hooks/use-authed-query.ts` rather than calling `useQuery` /
`useInfiniteQuery` directly. The wrappers bake in:

- **Auth gating** — `enabled` is AND-ed with `useAuthState().status === 'signed-in'`,
  so a query never fires while auth is still `hydrating` (which would send an
  unauthenticated request → BFF `401` → a stale empty result that doesn't
  self-heal). When auth resolves, the query runs automatically.
- **Hydrating-aware loading** — they expose `isAuthHydrating` so panels render a
  loading state during the auth window instead of a spurious empty state; a
  signed-out viewer resolves to empty (not an infinite spinner).

Pair this with `authenticatedApi.getData<T>()` (auto-unwraps the
`{ success, data }` envelope) for uniform transport across every tab.

## Dashboard Navigation Architecture

The dashboard uses a hybrid client-side navigation model that avoids Next.js server re-renders while keeping the URL in sync for refresh and back/forward support.

### URL State

All navigation state lives in URL search params on the dashboard root, `/` (legacy `/dashboard` paths redirect there via `apps/web/next.config.mjs`):

| Param | Purpose | Example |
|-------|---------|---------|
| `promptId` | Prompts tab: the selected prompt. Inbox: its prompt filter | `?tab=prompts&promptId=abc123` |
| `replyId` | Selected reply (shows detail panel) | `?tab=inbox&replyId=xyz` |
| `tab` | Active tab: `inbox` (default), `prompts`, `relationships` | `?tab=prompts` |
| `person` | Selected contact on the Relationships tab | `?tab=relationships&person=<id>` |
| `view`, `theirPromptId` | The drill-in to a contact's own prompts | `?tab=relationships&person=<id>&view=prompts` |
| `org` | The org context; absent means personal | `?org=<orgId>` |
| `q`, `status`, `readStatus` | Inbox search and filters | `?tab=inbox&status=archived` |
| `promptSort`, `promptStatus`, `promptQ` | Prompts sort, filter and search | `?tab=prompts&promptStatus=all` |
| `peopleSort`, `peopleQ`, `peopleFilter` | Relationships sort, search and filter | `?tab=relationships&peopleQ=sam` |
| `share` | One-shot signal after publishing a prompt; stripped once read | `?tab=prompts&promptId=abc123&share=1` |

Old tab names in links (`replies`, `performance`, `people`) still resolve, and are rewritten to the current name on landing. `?org=` is only a choice of view: the server checks it against the viewer's memberships, and switching orgs is a hard navigation so no cache seeded for the old context survives.

### Navigation Rules

1. **Prompt/reply/person selection uses `window.history.pushState`** — creates history entries for back/forward without triggering server component re-render.
2. **Switching to a different tab uses `pushState`**, so Back returns to the previous tab. Re-tapping the active tab uses `replaceState`: it resets the view rather than navigating, and pushing would stack duplicate entries. Both clear the selection params (`promptId`, `replyId`, `person`, `view`, `theirPromptId`), `q` and `share`, so a tab tap always lands on that tab's list. Inbox filter changes push; typing in search replaces, so Back isn't a slow backspace.
3. **Browser back/forward** — a `popstate` listener reads the URL and syncs React state.
4. **Server component renders on initial load and full refresh** — reads params from `searchParams`, fetches data, and hydrates React Query cache.
5. **Sidebar and bottom-nav items** are `<Link>`s whose plain left-click is intercepted (`apps/web/src/lib/nav-click.ts`), so open-in-new-tab still works through the `href`. List rows are buttons (`DashboardListRow`), not links.
6. **Tab-tap reset-to-list** — `DashboardTabContext` carries a monotonic `resetNonce` that `switchTab` bumps on every tap (including a re-tap of the active tab). Each tab subscribes (`RepliesTab`, `PromptsTab`, `PeopleClient`) and, via a mount-skip-guarded effect, clears its selection (`useUrlSyncedSelection`'s URL-silent `resetSilently`) and scrolls its list to the top. The mount-skip guard preserves deep-linked `?replyId=`/`?person=` selections on first paint (no self-clear, no extra fetch).

### Why Not Next.js `router.push`?

`router.push`/`router.replace` re-execute the page server component, which refetches all data. Since the dashboard already holds the data in the React Query cache, a server re-render is wasteful and causes visible loading flicker.

### Mobile List ↔ Detail Layout (`WorkspaceLayout`)

`WorkspaceLayout` is the two-pane list/detail container. On desktop (`md+`, ≥768px) both panes render side-by-side. On mobile it shows one pane at a time, driven by `activeMobilePane` (`'list' | 'detail'`):

- The **list pane stays mounted underneath** (so its scroll/state persist).
- The **detail pane** slides over it via framer-motion `AnimatePresence` (paired enter/exit; `initial={false}` so a deep-linked detail appears instantly rather than animating in).
- **Swipe-back gesture**: the detail pane is draggable rightward (`drag="x"`, direction-locked, elastic). Past the distance/velocity thresholds in `config/timing.ts` (`GESTURE.SWIPE_DISMISS_PX` / `SWIPE_DISMISS_VELOCITY`) it commits to the same `onEscape` clear-selection path used by the Back button and Escape key.
- **Reduced motion**: `useReducedMotion()` disables drag and swaps the slide for an opacity crossfade. (There is no global reduced-motion CSS guard — handle it per-component via framer-motion.)

## API Clients (client-side)

**NEVER use raw `fetch('/api/...')` in components or hooks.** Two clients exist, both in `packages/bff-client`. Both prepend the BFF base (`/api/v1`), set `Content-Type: application/json` for JSON bodies, and throw `ApiError` on non-ok responses.

### `authenticatedApi` — for authenticated endpoints (preferred)

Attaches the Bearer token and retries once on 401 with a fresh one.

```typescript
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';

const authenticatedApi = useAuthenticatedApi();

// The *Data methods unwrap the `{ success, data }` envelope. Prefer them.
const me = await authenticatedApi.getData<ProfileView>('/users/me');
await authenticatedApi.postData('/replies', { parentPostId, embed });
```

For uploads, pass `authenticatedApi.raw` to the shared helpers (`uploadAudioViaBff`, `uploadAvatarViaBff`) rather than building the request yourself.

**Rule:** Never manually construct `Authorization: Bearer` headers.

### `api` — for public/unauthenticated endpoints

```typescript
import { api, ApiError } from '@vox-pop/bff-client/client';

// Same-origin apps/web routes, outside /api/v1
await api.internal.post('/auth/dev-login');
```

## Avatar Initials

**NEVER inline** `handle.slice(0, 2).toUpperCase()` or `handle[0].toUpperCase()`. Use:

```typescript
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';

getInitials(handle)      // "AL" (2 chars, default)
getInitials(handle, 1)   // "A" (1 char)
```

## Dashboard Panel Composition

The dashboard list panels (Prompts / Inbox / Relationships) follow a fixed two-tier composition: one header bar, then rows. The visual tokens and "what NOT to do" rules live in [`specs/design-system.md` §7](./design-system.md#7-dashboard-panel-composition); this section covers the usage patterns.

### PanelHeader

A pure `left | title | right` bar that knows nothing about what fills it. A list panel puts search on the left and its pickers on the right:

```typescript
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelSearch } from '@/components/layout/PanelSearch';
import { PanelFilter } from '@/components/layout/PanelFilter';

<PanelHeader
  title={searchOpen ? undefined : 'Inbox'}
  headingLevel="h1"
  left={
    <PanelSearch
      open={searchOpen}
      onOpenChange={setSearchOpen}
      value={query}
      onChange={setQuery}
      label="Search Inbox"
    />
  }
  right={searchOpen ? undefined : <PanelFilter control={viewControl} />}
/>
```

- **Titles:** list panels use the tab noun (`"Prompts"`, `"Inbox"`, `"Relationships"`) with `headingLevel="h1"`. Detail panels use the instance (the prompt's title, the contact's name) with `titleAs="instance"`, which keeps it in sentence case.
- **Detail panels** put a mobile-only back button in `left` and the pane's actions in `right`.
- **Opening search hides the title and pickers** by not rendering them, so they leave the tab order too. That is why the panel owns `searchOpen`. Closing search clears the query.
- Inbox search runs on the server (`useReplySearch` → `/api/v1/replies/search`). Prompts and Relationships search the loaded list.
- `PanelControls` and `ListControls`, the old second row, no longer exist.

### DashboardListRow

```typescript
import { DashboardListRow } from '@/components/layout/DashboardListRow';

<DashboardListRow
  isSelected={isSelected}
  onSelect={() => onSelect(item)}
  emphasis={isArchived ? 'subtle' : !isRead ? 'unread' : 'default'}
  title={displayName}
  titleBadges={<><UnreadDot /><Badge>Archived</Badge></>}
  metaLine={<span>{count} replies · {relative}</span>}
  rightSlot={<ChevronRight className="h-4 w-4" />}
/>
```

Slot rules:

- **`leftSlot`** — icon or checkbox. No list uses an avatar today.
- **`title`** — pass a plain string or a single inline element (Link / span). Don't pass a flex container with nested decorations — the primitive wraps `title` in its own `text-sm font-medium line-clamp-1` span and nested layouts get clipped.
- **`titleBadges`** — sibling decorations next to the title: unread indicators, status pills, timestamps. Renders unclamped, so this is where you put things that need to escape the title's line-clamp.
- **`metaLine`** — inherits the primitive's `text-xs text-muted-foreground`. Don't override the font size.
- **`extraRow`** — optional third row for things like the Prompts tab's sentiment bar. Most rows don't need this.
- **`rightSlot`** — actions / chevron / menu. Match the visual weight to peer panels where possible (a chevron on Relationships, a menu on Prompts; the Inbox carries more because of audio, and that's fine).

### Chips

```typescript
import { Chip } from '@vox-pop/ui/components/ui/chip';

<Chip>Positive</Chip>
<Chip variant="removable" removeLabel="Remove tag news" onRemove={removeTag}>news</Chip>
<Chip variant="toggle" pressed={on} onPressedChange={setOn}>Unread</Chip>
```

Use it for every tag, insight and filter pill. On a removable chip the whole pill is the button, because an X on its own is too small to tap. It replaced `RemovableChip`.

## Timing Constants

**NEVER hardcode** debounce timeouts, staleTime values, or animation delays:

```typescript
import { TIMING } from '@/config/timing';

TIMING.NOTES_DEBOUNCE      // 1000ms
TIMING.STALE_TIME.PEOPLE        // 60_000ms
// ... (refer to config for complete set)
```

## App Constants

**NEVER hardcode** domain names, app name, or widget references:

```typescript
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

APP_CONFIG.PUBLIC_BASE_URL  // share links: the public site, never the dashboard origin
APP_CONFIG.PUBLIC_HOST      // the same host without a scheme, for display
APP_CONFIG.BASE_URL         // the origin this app runs on
```

Every value comes from an env var with a real host as its default (`packages/bff-client/config/app.ts`). The widget's script and tag names are `WIDGET_SCRIPT` and `WIDGET_TAG` in `packages/shared/types/prompt-share.ts`.

## Dynamic Imports for Heavy Panels

Panels that only render when an item is selected use `next/dynamic` to keep them out of the initial bundle:

```typescript
import dynamic from 'next/dynamic';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then(m => m.ReplyDetailPanel),
    { loading: () => <Skeleton /> }
);
```

Use `DetailPaneSkeleton` (`apps/web/src/components/layout/PaneSkeleton.tsx`) as the loading state. Currently dynamically imported: `ReplyDetailPanel`, `PromptDetailPanel`, `PersonDetailPanel`, `PersonPromptsPanel` and `PersonPromptDetailPanel`.

## Server-Side Data Deduplication

Use `serverProxy.users.getCachedUserByUid` (a React `cache()` wrapper, `packages/bff-client/server-proxy.ts`) instead of `getUserDataByUid` in server components. This deduplicates the BFF call when both the layout (auth check) and page (data fetch) need the same user profile:

```typescript
const user = await serverProxy.users.getCachedUserByUid(userId);
```

## Bundle Analysis

Run `npm run analyze -w @vox-pop/web` to generate a bundle visualization. The script sets `ANALYZE=true` and builds with webpack, because the analyzer reports nothing under Turbopack.

## PWA & Service Worker

The app installs as a PWA. Three moving parts:

1. **Manifest** (`apps/web/public/manifest.json`) — `name`, icons, `start_url`, `theme_color`, and `shortcuts` (Dashboard at `/dashboard/prompts`, which redirects to `/prompts`; New Prompt at `/prompts/new`). Shortcuts surface on installed-app long-press (Android) and 3D-touch (iOS).

2. **Service worker** (`apps/web/src/sw-template.js`, copied unchanged to `apps/web/public/sw.js` by `apps/web/src/scripts/generate-sw.js` on every dev start and build) — the offline page and its assets, and Web Push. Push is standard VAPID: the page subscribes with `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, the BFF sends, and the worker needs no config. There is no Firebase in it. Caching is an allowlist of the offline shell only. API calls, `/_next/` and RSC payloads are never cached: earlier versions cached the last two and served stale builds. Bump `STATIC_CACHE_NAME` when the cached set changes.

3. **Registration** (`apps/web/src/components/ServiceWorkerRegister.tsx`, mounted in `ClientProviders`) — checks `document.readyState === "complete"` and calls the handler directly if so; otherwise attaches a `load` listener with `{ once: true }`. Without the readyState branch, the listener attaches *after* `load` already fired and SW never registers in production — don't "simplify" this back to a bare `addEventListener("load", ...)`.

Update notifications surface via Sonner toast ("Update available / Refresh"), at most once per tab session. The Refresh action posts `{ type: 'SKIP_WAITING' }` to the waiting SW, listens for `controllerchange`, and reloads once.

## Create-Prompt Title Suggestion

When a creator records a prompt audio on `/prompts/new`, the Web Speech API runs in parallel with `MediaRecorder` to transcribe the recording live. That transcript is used for **one thing**: a suggested title.

- **Title** (`apps/web/src/components/features/prompt/CreatePromptForm.tsx`) — filled only when Chrome's on-device Prompt API (`window.LanguageModel`, Gemini Nano) is available. The helper at `apps/web/src/lib/ai/generate-prompt-title.ts` summarizes the transcript into a question-style title under 60 chars. A new take replaces a title that is still the previous suggestion, never one the creator typed. On browsers without the Prompt API (Firefox, Safari, older Chrome, missing model download) the title stays blank — we deliberately do **not** fall back to a server-side LLM.
- **Description is never touched.** It used to be overwritten with the live transcript on every stop. That conflated the creator's own framing with a fact about the audio, and any take over ~25 seconds overflowed the 200-character field — an edit forced on a flow that has none. Removed 2026-11-07.
- **The real transcript is Antiphony's.** `POST /api/v1/prompts` opts every prompt into `processing.transcribe` server-side (as `reply-creation.ts` does for replies); it arrives on `embed.transcript`. Anything that wants the prompt's words — captions, the share video, the prompt detail page — reads that, not the browser's.

The STT lifecycle is owned by `apps/web/src/hooks/use-speech-recognition.ts`:
- `start()` / `stop()` mirror the audio recorder's state via a `useEffect` watching `isRecording`
- `onFinal` fires once when the engine emits its `end` event, receiving the accumulated finalized transcript (interim fragments excluded)
- Errors (`no-speech`, `network`, `not-allowed`) are swallowed — the audio recording is the source of truth, STT is best-effort

Browser support:
- **Chrome (desktop + Android)**: ✅ uses Google's server-side STT (audio leaves the device)
- **Safari (desktop + iOS 14.5+)**: ✅ on-device STT
- **Firefox**: ❌ no support — feature gracefully no-ops, recording still works, user types the title by hand

Not wired for reply recording (`ReplyDot`) — intentional. A reply has no title to suggest.

## Audio Playback & MediaSession

Web playback goes through `ListenDot` in `packages/brand-ui`, a plain `HTMLAudioElement` behind the brand dot. Most surfaces render it through `AudioDot`, which passes the same props down. There is no `AudioPlayer` on web; the one in `apps/mobile` is separate. The Inbox list's inline play button uses `apps/web/src/hooks/use-audio-playback.ts` instead and does not claim lockscreen controls.

```tsx
<AudioDot
  // …audio props
  mediaSession={{ title: prompt.record.title, artist: prompt.author.displayName }}
/>
```

With `mediaSession` set, the dot claims the global `navigator.mediaSession` on play: it fills in the lockscreen metadata, handles play, pause and seek-to, and reports position through `setPositionState` so the lockscreen scrubber stays accurate.

MediaSession is a browser-wide singleton, so `ListenDot` keeps a module-scoped `currentMediaSessionOwner` token. Whichever dot played last owns it, and a dot checks that it is still the owner before mirroring state or clearing the session on unmount. Otherwise it would stomp on whatever player took over.

When adding a new playback surface, pass a `mediaSession` prop with a meaningful `title` (the user-visible label on the lockscreen) and `artist` (typically the speaker or "Vox Pop reply" / "Vox Pop prompt").

### MediaSession authoring rules (recurring review gotchas)

These two bite every audio/visualizer surface and show up repeatedly in code review — apply them up front:

- **Read mutable values from a ref inside long-lived handlers, never close over a local.** `setActionHandler('play' | 'pause' | 'seekto', …)` (and any `requestAnimationFrame` loop or effect-scoped subscription) outlives the render that installed it. If you capture the local `audio`/`analyser`/prop value, a later `audioUrl` change swaps `audioRef.current` while the handler still drives the old, destroyed instance — lockscreen keys silently control nothing. Read `audioRef.current` (or a `latestPropRef`) at call time. Same reason `ListenDot` keeps `mediaSessionRef`.
- **Guard bare `navigator` / `window` for SSR + test environments.** Module-level helpers and anything reachable outside a user-gesture/effect must check `typeof navigator === 'undefined'` (or `typeof window === 'undefined'`) before touching the global — `'mediaSession' in navigator` throws if `navigator` is undefined. `'use client'` is not enough: the module is still evaluated server-side, and jsdom/Vitest may lack the API.
