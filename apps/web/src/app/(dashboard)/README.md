# Dashboard Route Group `(dashboard)`

Authenticated routes that share the workspace `AppLayout` (sidebar, top bar, org switcher). `layout.tsx` verifies the session and redirects unauthenticated users to `/login`.

## Routes

| Route | File | What it does |
| :--- | :--- | :--- |
| `/dashboard` | `dashboard/page.tsx` | The unified dashboard — prompts list, replies, and people, driven by query params (`?promptId=`, `?replyId=`, `?tab=people&person=`). |
| `/dashboard/prompts` | `dashboard/prompts/page.tsx` | Legacy redirect → `/dashboard` (preserves `promptId` + `replyId`). Kept for old inbound links. |
| `/dashboard/people` | `dashboard/people/page.tsx` | Legacy redirect → `/dashboard?tab=people` (preserves `person`). Same reason. |

Deep-linking to a specific prompt, reply, or person is always done via query params on `/dashboard` — never via a nested route. If you find yourself reaching for `/dashboard/people/[id]` or similar, add a query param instead.

## Elsewhere

Other authenticated surfaces (onboarding, settings, prompt creation) live in the `(focus)` route group — they use a distraction-free layout, not the workspace chrome.
