# Dashboard Route Group `(dashboard)`

Authenticated routes that share the workspace `AppLayout` (sidebar, top bar, org switcher). `layout.tsx` verifies the session and redirects unauthenticated users to `/login`.

## Routes

The dashboard has three tabs — **Prompts · Inbox · Relationships** (in that
order; Inbox is the default landing). The active tab is always reflected in
the URL as `?tab=<prompts|inbox|relationships>` (canonicalized in `AppLayout`),
so every tab is a shareable, back-button-able link. Every tab has been renamed
at least once — `prompts` was formerly `performance`, `relationships` was
formerly `people`, and `inbox` was formerly `replies` — and all three old
values are still accepted as aliases.

`inbox` is the vocabulary `apps/mobile` already shipped with (its tab, its
`inbox_cache` table, `services/inbox.ts`), so the two surfaces now name the
feed the same thing. The *entity* is still a reply; only the tab is an inbox,
which is why the components remain `RepliesTab` / `ReplyFeedPanel`.

| Route | File | What it does |
| :--- | :--- | :--- |
| `/dashboard` | `dashboard/page.tsx` | The unified dashboard — prompts, inbox, and relationships, driven by query params (`?tab=`, `?promptId=`, `?replyId=`, `?person=`). Bare `/dashboard` lands on Inbox and canonicalizes to `?tab=inbox`. |
| `/dashboard/prompts` | `dashboard/prompts/page.tsx` | Path-form alias → `/dashboard?tab=prompts` (preserves `promptId` + `replyId`). |
| `/dashboard/inbox` | `dashboard/inbox/page.tsx` | Path-form alias → `/dashboard?tab=inbox` (preserves `promptId` + `replyId`). |
| `/dashboard/relationships` | `dashboard/relationships/page.tsx` | Path-form alias → `/dashboard?tab=relationships` (preserves `person`). |
| `/dashboard/replies` | `dashboard/replies/page.tsx` | Legacy alias → `/dashboard?tab=inbox` (renamed). |
| `/dashboard/people` | `dashboard/people/page.tsx` | Legacy alias → `/dashboard?tab=relationships` (renamed). |
| `/dashboard/performance` | `dashboard/performance/page.tsx` | Legacy alias → `/dashboard?tab=prompts` (renamed). |

Deep-linking to a specific prompt, reply, or person is always done via query params on `/dashboard` — never via a nested route. If you find yourself reaching for `/dashboard/relationships/[id]` or similar, add a query param instead.

## Elsewhere

Other authenticated surfaces (onboarding, settings, prompt creation) live in the `(focus)` route group — they use a distraction-free layout, not the workspace chrome.
