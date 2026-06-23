# Dashboard Route Group `(dashboard)`

Authenticated routes that share the workspace `AppLayout` (sidebar, top bar, org switcher). `layout.tsx` verifies the session and redirects unauthenticated users to `/login`.

## Routes

The dashboard has three tabs — **Prompts · Replies · Relationships** (in that
order; Replies is the default landing). The active tab is always reflected in
the URL as `?tab=<prompts|replies|relationships>` (canonicalized in `AppLayout`),
so every tab is a shareable, back-button-able link. `prompts` was formerly
`performance` and `relationships` was formerly `people` — both old values are
still accepted as aliases.

| Route | File | What it does |
| :--- | :--- | :--- |
| `/dashboard` | `dashboard/page.tsx` | The unified dashboard — prompts, replies, and relationships, driven by query params (`?tab=`, `?promptId=`, `?replyId=`, `?person=`). Bare `/dashboard` lands on Replies and canonicalizes to `?tab=replies`. |
| `/dashboard/prompts` | `dashboard/prompts/page.tsx` | Path-form alias → `/dashboard?tab=prompts` (preserves `promptId` + `replyId`). |
| `/dashboard/replies` | `dashboard/replies/page.tsx` | Path-form alias → `/dashboard?tab=replies` (preserves `promptId` + `replyId`). |
| `/dashboard/relationships` | `dashboard/relationships/page.tsx` | Path-form alias → `/dashboard?tab=relationships` (preserves `person`). |
| `/dashboard/people` | `dashboard/people/page.tsx` | Legacy alias → `/dashboard?tab=relationships` (renamed). |
| `/dashboard/performance` | `dashboard/performance/page.tsx` | Legacy alias → `/dashboard?tab=prompts` (renamed). |

Deep-linking to a specific prompt, reply, or person is always done via query params on `/dashboard` — never via a nested route. If you find yourself reaching for `/dashboard/relationships/[id]` or similar, add a query param instead.

## Elsewhere

Other authenticated surfaces (onboarding, settings, prompt creation) live in the `(focus)` route group — they use a distraction-free layout, not the workspace chrome.
