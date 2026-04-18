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
- `['people-list']` — people list
- `['prompt', promptId]` — single prompt
- `['replies', promptId, showArchived]` — replies for a prompt (note the `showArchived` boolean)
- `['prompts', searchQuery]` — infinite query populated by Firestore `onSnapshot`

Both `/dashboard/prompts` and `/dashboard/people` use this pattern.

## Dashboard Navigation Architecture

The dashboard uses a hybrid client-side navigation model that avoids Next.js server re-renders while keeping the URL in sync for refresh and back/forward support.

### URL State

All navigation state lives in URL search params on `/dashboard`:

| Param | Purpose | Example |
|-------|---------|---------|
| `promptId` | Selected prompt (shows reply list) | `?promptId=abc123` |
| `replyId` | Selected reply (shows detail panel) | `?promptId=abc123&replyId=xyz` |
| `tab` | Active tab (omitted = prompts) | `?tab=people` |
| `person` | Selected person on People tab | `?tab=people&person=handle` |

### Navigation Rules

1. **Prompt/reply/person selection uses `window.history.pushState`** — creates history entries for back/forward without triggering server component re-render.
2. **Tab switching uses `window.history.replaceState`** — changes the tab param but preserves other params and doesn't add a history entry.
3. **Browser back/forward** — a `popstate` listener reads the URL and syncs React state.
4. **Server component renders on initial load and full refresh** — reads params from `searchParams`, fetches data, and hydrates React Query cache.
5. **Prompt list items** use `<Link>` with `onClick` interceptor — regular clicks are client-side, right-click/new-tab still works via the `href`.

### Why Not Next.js `router.push`?

`router.push`/`router.replace` re-execute the page server component, which refetches all data. Since the dashboard already has real-time Firestore listeners and React Query cache, a server re-render is wasteful and causes visible loading flicker.

### Three-Pane Layout (Mobile)

`ThreePaneLayout` shows one pane at a time on mobile (`< 1024px`), determined by `activeMobilePane`:

- `'left'` — No prompt selected (prompt list)
- `'middle'` — Prompt selected, no reply (reply list)
- `'right'` — Reply selected (reply detail)

On desktop, all three panes are visible simultaneously.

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

## Panel Headers

All three-pane layout panels use the shared `PanelHeader` component for the top bar:

```typescript
import { PanelHeader } from '@/components/layout/PanelHeader';

<PanelHeader title="Replies" />
<PanelHeader title="Activity" left={<BackButton />} />
<PanelHeader right={<span>4 contacts</span>}>{pills}</PanelHeader>
```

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

Use `getCachedUserByUid` (React `cache()` wrapper) instead of `userService.getUserDataByUid` in server components. This deduplicates the Firestore read when both the layout (auth check) and page (data fetch) need the same user profile:

```typescript
import { getCachedUserByUid } from '@/services/users';

const user = await getCachedUserByUid(userId);
```

## Bundle Analysis

Run `npm run analyze -w @vox-pop/web` to generate a bundle visualization. Requires `ANALYZE=true` env var (the script sets it automatically).
