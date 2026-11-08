---
status: active
last_validated: 2026-11-07
---

# Frontend Patterns

## Dual-Register Styling

The app has two coexisting visual registers — **Workspace** (dashboard, auth, settings) and **Editorial** (creator public pages). Both are defined in `apps/web/src/app/globals.css`; the Editorial register is a scoped overlay applied via a `.theme-editorial` class.

### How the scope is applied

`AppLayout` (`apps/web/src/components/layout/AppLayout.tsx`) computes `isEditorialPublic = variant === 'public' && !!publicHandle` and passes `theme-editorial` through to `Shell`'s className. The class overrides a narrow slice of CSS variables for all descendants — consumers never branch on register, they just consume the token.

```tsx
// In AppLayout
const isEditorialPublic = variant === 'public' && !!publicHandle;

return (
    <Shell
        variant={variant}
        className={cn(isDashboard && 'flex-row', isEditorialPublic && 'theme-editorial')}
    >
        {/* chrome + children all inherit the register's tokens */}
    </Shell>
);
```

### Rules

- Editorial applies **only** when `publicHandle` is set. Login, onboard, focus routes stay workspace.
- Never mix the two in a single page. If a route is ambiguous, decide the register first.
- Consumers reference tokens (`bg-background`, `text-ink-strong`, `border-rule`) — not hex values or raw HSL.
- For authoring details (tokens, typography, dot vocabulary) see `specs/design-system-public.md`.

## Server-Side Hydration Pattern

Dashboard pages use server components to fetch data and hydrate React Query cache, avoiding client-side loading spinners:

```typescript
// In page.tsx (Server Component)
const queryClient = new QueryClient();
// TODO(decoupling): Replace direct service calls with API fetch when frontend/backend are split
const data = await someService.getData(userId);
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
- `['prompts', searchQuery]` — infinite query; the server seeds `['prompts', '']` and the hook fetches from the BFF for anything else (search)

The dashboard page (`apps/web/src/app/(dashboard)/page.tsx`) seeds all of these.

### Authenticated data hooks: `useAuthedQuery` / `useAuthedInfiniteQuery`

All dashboard data hooks (`use-reply-feed`, `use-reply-search`,
`use-dashboard-data`, `PeoplePageClient`) fetch through the shared wrappers in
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
| `promptId` | Selected prompt (shows reply list) | `?promptId=abc123` |
| `replyId` | Selected reply (shows detail panel) | `?promptId=abc123&replyId=xyz` |
| `tab` | Active tab: `inbox` (default), `prompts`, `relationships` | `?tab=prompts` |
| `person` | Selected contact on the Relationships tab | `?tab=relationships&person=handle` |

### Navigation Rules

1. **Prompt/reply/person selection uses `window.history.pushState`** — creates history entries for back/forward without triggering server component re-render.
2. **Tab switching uses `window.history.replaceState`** — sets the `tab` param and **clears the `replyId`/`person` selection params** so a tab tap always lands on that tab's list, never a stale detail pane.
3. **Browser back/forward** — a `popstate` listener reads the URL and syncs React state.
4. **Server component renders on initial load and full refresh** — reads params from `searchParams`, fetches data, and hydrates React Query cache.
5. **Prompt list items** use `<Link>` with `onClick` interceptor — regular clicks are client-side, right-click/new-tab still works via the `href`.
6. **Tab-tap reset-to-list** — `DashboardTabContext` carries a monotonic `resetNonce` that `switchTab` bumps on every tap (including a re-tap of the active tab). Each tab subscribes (`RepliesTab`, `PeopleClient`) and, via a mount-skip-guarded effect, clears its selection (`useUrlSyncedSelection`'s URL-silent `resetSilently`) and scrolls its list to the top. The mount-skip guard preserves deep-linked `?replyId=`/`?person=` selections on first paint (no self-clear, no extra fetch).

### Why Not Next.js `router.push`?

`router.push`/`router.replace` re-execute the page server component, which refetches all data. Since the dashboard already holds the data in the React Query cache, a server re-render is wasteful and causes visible loading flicker.

### Mobile List ↔ Detail Layout (`WorkspaceLayout`)

`WorkspaceLayout` is the two-pane list/detail container. On desktop (`md+`, ≥768px) both panes render side-by-side. On mobile it shows one pane at a time, driven by `activeMobilePane` (`'list' | 'detail'`):

- The **list pane stays mounted underneath** (so its scroll/state persist).
- The **detail pane** slides over it via framer-motion `AnimatePresence` (paired enter/exit; `initial={false}` so a deep-linked detail appears instantly rather than animating in).
- **Swipe-back gesture**: the detail pane is draggable rightward (`drag="x"`, direction-locked, elastic). Past the distance/velocity thresholds in `config/timing.ts` (`GESTURE.SWIPE_DISMISS_PX` / `SWIPE_DISMISS_VELOCITY`) it commits to the same `onEscape` clear-selection path used by the Back button and Escape key.
- **Reduced motion**: `useReducedMotion()` disables drag and swaps the slide for an opacity crossfade. (There is no global reduced-motion CSS guard — handle it per-component via framer-motion.)

## API Clients (client-side)

**NEVER use raw `fetch('/api/...')` in components or hooks.** Two API clients exist:

### `authenticatedApi` — For authenticated endpoints (preferred)

Available from the auth context. Auto-attaches Bearer token and retries once on 401 with a fresh token.

```typescript
const { authenticatedApi } = useAuth();

// Authenticated GET
const data = await authenticatedApi.get<UserProfile>('/users/me');

// Authenticated POST
await authenticatedApi.post('/replies', { promptId, audioUrl });

// FormData upload with auth
const response = await authenticatedApi.raw('/uploads/audio', { method: 'POST', body: formData });

// Raw token for postMessage (escape hatch — prefer API methods)
const token = await authenticatedApi.getToken();
```

**Rule:** Never manually construct `Authorization: Bearer` headers. Use `authenticatedApi` instead.

### `api` — For public/unauthenticated endpoints

Auth-agnostic. Used for public endpoints, session creation in the auth provider, embed flows, and dev/internal routes.

```typescript
import { api, ApiError } from '@/lib/api/client';

// Public GET (no auth needed)
const prompt = await api.get<PromptView>('/prompts/${id}/public');

// Dev/internal routes
await api.internal.post('/auth/dev-login');
```

Both clients auto-prepend `/api/v1`, set `Content-Type: application/json`, and throw `ApiError` on non-ok responses.

## Avatar Initials

**NEVER inline** `handle.slice(0, 2).toUpperCase()` or `handle[0].toUpperCase()`. Use:

```typescript
import { getInitials } from '@/lib/utils/get-initials';

getInitials(handle)      // "AL" (2 chars, default)
getInitials(handle, 1)   // "A" (1 char)
```

## Dashboard Panel Composition

The dashboard list panels (Prompts / Inbox / Relationships) follow a fixed three-tier composition. The visual tokens and "what NOT to do" rules live in [`specs/design-system.md` §7](./design-system.md#7-dashboard-panel-composition); this section covers the usage patterns.

### PanelHeader

```typescript
import { PanelHeader } from '@/components/layout/PanelHeader';

<PanelHeader title="Inbox" />
<PanelHeader title="Reply Detail" left={<BackButton />} right={<ActionButtons />} />
```

List panels are titled with the tab noun (`"Prompts"`, `"Inbox"`, `"Relationships"`). Detail panels are titled with the instance (the prompt's title, the contact's handle) via `titleAs="instance"`.

For list panels, keep `PanelHeader.right` empty — the panel's filter/sort affordance belongs in the `PanelControls` row below. Mixing the two creates the chrome asymmetry that PR #424 fixed.

### PanelControls

```typescript
import { PanelControls } from '@/components/layout/PanelControls';

<PanelControls>
  <div className="relative flex-1">
    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 ..." />
    <Input placeholder="Search…" className="pl-7 h-8" aria-label="Search" />
  </div>
  <Select value={sortKey} onValueChange={setSortKey}>
    <SelectTrigger className="h-8 w-40" aria-label="Sort by">
      <SelectValue />
    </SelectTrigger>
    ...
  </Select>
</PanelControls>
```

Pattern: search input (`flex-1`) on the left, one affordance on the right (`Select` for sort, or a View filter on Replies). The search/filter inputs are fully wired — Replies has server-side reply search (`useReplySearch` → `/api/v1/replies/search`) plus a View filter; People and Performance have client-side search + sort over the loaded list.

### DashboardListRow

```typescript
import { DashboardListRow } from '@/components/layout/DashboardListRow';

<DashboardListRow
  isSelected={isSelected}
  onSelect={() => onSelect(item)}
  emphasis={isArchived ? 'subtle' : !isRead ? 'unread' : 'default'}
  leftSlot={<Avatar className="h-9 w-9">...</Avatar>}
  title={displayName}
  titleBadges={<><UnreadDot /><Badge>Archived</Badge></>}
  metaLine={<span>{count} replies · {relative}</span>}
  rightSlot={<ChevronRight className="h-4 w-4" />}
/>
```

Slot rules:

- **`leftSlot`** — avatar / icon / checkbox. Standardize on `h-9 w-9` (matches shadcn `Avatar` default) for any panel that has one. Panels without an avatar concept (Performance) omit the slot entirely.
- **`title`** — pass a plain string or a single inline element (Link / span). Don't pass a flex container with nested decorations — the primitive wraps `title` in its own `text-sm font-medium line-clamp-1` span and nested layouts get clipped.
- **`titleBadges`** — sibling decorations next to the title: unread indicators, status pills, timestamps. Renders unclamped, so this is where you put things that need to escape the title's line-clamp.
- **`metaLine`** — inherits the primitive's `text-xs text-muted-foreground`. Don't override the font size.
- **`extraRow`** — optional third row for things like Performance's sentiment bar. Most rows don't need this.
- **`rightSlot`** — actions / chevron / menu. Match the visual weight to peer panels where possible (a single chevron on People, a single menu on Performance — Replies inherently carries more because of audio + engagement, that's fine).

### Filter chips

```typescript
import { RemovableChip } from '@/components/ui/removable-chip';

<RemovableChip label={chip.label} onRemove={chip.clear} />
```

Wraps shadcn `Badge variant="secondary"` with an inline `X` icon. Use this everywhere chips appear so they match the rest of the dashboard's badge register.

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
import { APP_CONFIG } from '@/config/app';

APP_CONFIG.DOMAIN         // 'voxpop.com'
APP_CONFIG.NAME           // 'Vox Pop'
APP_CONFIG.WIDGET_SCRIPT  // 'widget.js'
APP_CONFIG.WIDGET_TAG     // 'vox-pop-prompt'
APP_CONFIG.BASE_URL       // from env var
```

## Dynamic Imports for Heavy Panels

Panels that only render when an item is selected use `next/dynamic` to keep them out of the initial bundle:

```typescript
import dynamic from 'next/dynamic';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then(m => m.ReplyDetailPanel),
    { loading: () => <Skeleton /> }
);
```

Currently dynamically imported: `ReplyDetailPanel`, `PersonSignalsPanel`, `PersonProfilePanel`.

## Server-Side Data Deduplication

Use `serverProxy.users.getCachedUserByUid` (a React `cache()` wrapper, `packages/bff-client/server-proxy.ts`) instead of `getUserDataByUid` in server components. This deduplicates the BFF call when both the layout (auth check) and page (data fetch) need the same user profile:

```typescript
const user = await serverProxy.users.getCachedUserByUid(userId);
```

## Bundle Analysis

Run `npm run analyze -w @vox-pop/web` to generate a bundle visualization. Requires `ANALYZE=true` env var (the script sets it automatically).

## PWA & Service Worker

The app installs as a PWA. Three moving parts:

1. **Manifest** (`apps/web/public/manifest.json`) — `name`, icons, `start_url`, `theme_color`, and `shortcuts` (Dashboard at `/dashboard/prompts`, New Prompt at `/prompts/new`). Shortcuts surface on installed-app long-press (Android) and 3D-touch (iOS).

2. **Service worker** (`apps/web/src/sw-template.js`, generated to `apps/web/public/sw.js`) — handles offline page fallback, static asset caching, and FCM background push notifications. Regenerated on every `npm run dev` / `npm run build` by `apps/web/src/scripts/generate-sw.js`, which substitutes `NEXT_PUBLIC_FIREBASE_*` env vars into the template. (This is FCM *web push* only — the Firebase Messaging compat script loaded from gstatic inside the service worker. It is the one Firebase client surface left; there is no Firebase Auth, Firestore or Storage.) The FCM init is guarded by a config-presence check (`hasFirebaseConfig`) so dev environments without Firebase env vars don't break SW evaluation — without this guard, `firebase.initializeApp({apiKey: "", ...})` throws and the SW silently fails to register, killing installability.

3. **Registration** (`apps/web/src/components/ServiceWorkerRegister.tsx`, mounted in `ClientProviders`) — checks `document.readyState === "complete"` and calls the handler directly if so; otherwise attaches a `load` listener with `{ once: true }`. Without the readyState branch, the listener attaches *after* `load` already fired and SW never registers in production — don't "simplify" this back to a bare `addEventListener("load", ...)`.

Update notifications surface via Sonner toast ("A new version is ready / Refresh"). The Refresh action posts `{ type: 'SKIP_WAITING' }` to the waiting SW, listens for `controllerchange`, and reloads.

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

`AudioPlayer.tsx` accepts an optional `mediaSession` prop:

```tsx
<AudioPlayer
  audioUrl={...}
  mediaSession={{ title: prompt.record.title, artist: prompt.author.displayName }}
/>
```

When set, the player claims the global `navigator.mediaSession` on play — populates lockscreen metadata, wires action handlers for play/pause/seek-back/seek-forward/seek-to, and mirrors playback position via `setPositionState` so the lockscreen scrubber stays accurate. Audio survives screen lock; hardware media keys, Bluetooth, and car controls all work.

Because MediaSession is a browser-global singleton, `AudioPlayer` uses a module-scoped `currentMediaSessionOwner` token: whichever instance most recently emitted `play` becomes the owner, and previous owners check ownership via identity comparison before mirroring state. Cleanup on unmount only clears the global if this instance is still the owner — otherwise it would stomp on whatever player took over.

`ListenDot` (`@vox-pop/brand-ui`) accepts the **same** `mediaSession` prop shape, backed by a plain `HTMLAudioElement` instead of WaveSurfer, and uses the same owner-token pattern. The dashboard reply detail (`ReplyDetailPanel`) drives lockscreen controls through the listen-dot's `mediaSession`, not `AudioPlayer`.

When adding a new playback surface, pass a `mediaSession` prop with a meaningful `title` (the user-visible label on the lockscreen) and `artist` (typically the speaker or "Vox Pop reply" / "Vox Pop prompt").

### MediaSession authoring rules (recurring review gotchas)

These two bite every audio/visualizer surface and show up repeatedly in code review — apply them up front:

- **Read mutable values from a ref inside long-lived handlers, never close over a local.** `setActionHandler('play' | 'pause' | 'seekto', …)` (and any `requestAnimationFrame` loop or effect-scoped subscription) outlives the render that installed it. If you capture the local `audio`/`analyser`/prop value, a later `audioUrl` change swaps `audioRef.current` while the handler still drives the old, destroyed instance — lockscreen keys silently control nothing. Read `audioRef.current` (or a `latestPropRef`) at call time. Same reason `AudioPlayer` keeps `mediaSessionRef`.
- **Guard bare `navigator` / `window` for SSR + test environments.** Module-level helpers and anything reachable outside a user-gesture/effect must check `typeof navigator === 'undefined'` (or `typeof window === 'undefined'`) before touching the global — `'mediaSession' in navigator` throws if `navigator` is undefined. `'use client'` is not enough: the module is still evaluated server-side, and jsdom/Vitest may lack the API.
