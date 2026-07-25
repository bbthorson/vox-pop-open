---
status: active
last_validated: 2026-07-25
---

# UX/UI Audit — July 2026 (apps/web, "the inbox")

Code-level UX audit of `apps/web` — the creator-facing inbox: the three-tab
dashboard (Replies · Prompts · Relationships), the shell that wraps it, and the
focus-group pages (`/settings`, `/prompts/new`, `/onboard`, `/login`). The
public creator pages and the embed moved to `apps/public` / `apps/embed` in the
apps-public split and are out of scope here.

Companion / predecessor: `docs/archive/ux-audit-2026-06.md`. That audit covered
all three surfaces; this one goes deeper on the one that's left in this app, and
tracks which of its dashboard findings actually landed (see § Prior-audit
status).

Findings were read against `specs/design-system.md`, `specs/frontend-patterns.md`,
and the BFF's own route surface (`apps/vox-pop-api/src/adapters/inbound/rest/`).
One finding (**S1**) was reproduced with a throwaway Vitest probe against the
real component; the rest are traced to specific lines.

---

## Executive summary

The inbox's *composition* is in good shape. The three-tier panel system
(`PanelHeader` / `ListControls` / `DashboardListRow`) genuinely delivers on its
promise — the three tabs read as siblings, the empty states are specific and
well-written, SSR cache seeding means the inbox paints without a spinner, and
the mobile list↔detail pane with swipe-back is better than most products this
size ship.

The problems are almost all in the *state* layer, and they cluster around one
theme: **write paths that don't close the loop.**

1. **Archiving or deleting a reply from the inbox does nothing visible.** The
   status mutation writes to a React Query key the inbox feed doesn't use. You
   get a success toast and an unchanged list.
2. **Nothing in `apps/web` ever marks a reply read.** The BFF has the endpoint;
   nobody calls it. So every reply is bold-unread forever, the "Unread" filter
   is a synonym for "Live", and the OS/PWA app badge counts up and can never
   come down.
3. **The URL of every non-dashboard page is rewritten to `/?tab=replies` on
   mount** — `/settings`, `/prompts/new`, `/onboard`, and `/login` all lie in the
   address bar. Refresh or bookmark from Settings lands you on the dashboard.
4. **Inbox audio playback has no failure path**, while the secondary Performance
   tab's player has a correct one. The primary surface got the worse
   implementation.

Each of 1–3 is small to fix and each one silently breaks a core loop. Nothing in
the 129-test web suite catches any of them — the entire Replies path
(`RepliesTab`, `ReplyFeedPanel`, `ReplyListItem`, `ReplyDetailPanel`,
`use-reply-feed`, `use-reply-search`, `use-reply-status`) has zero test files,
while the two secondary tabs are covered.

---

## Inbox core (Replies tab)

### High

- **R1 — Archive and Delete never update the inbox list.** — ✅ **Fixed (this
  branch).** Cache surgery extracted to `hooks/reply-cache.ts`, which walks all
  four reply cache families and reads each one's own filter off its query key
  (patch, then evict what no longer matches). Optimistic with exact rollback.
  20 tests added; 3 of the hook-level ones fail against the old implementation.
  `use-reply-status.ts` snapshots and rolls back `['replies', activePromptId]`
  (`:23`, `:45`) and invalidates `['replies']` (`:54`). The inbox feed lives
  under `['replies-feed', replyFeedFilterKey(filters)]`
  (`use-reply-feed.ts:75`). React Query matches invalidation keys by *prefix
  element*, and `'replies-feed' !== 'replies'` — so nothing matches. `RepliesTab`
  also passes `activePromptId: null` (`:147`), so the optimistic
  `getQueryData(['replies', null])` returns `undefined` and the optimistic
  branch is skipped too. Net effect: the user archives a reply, sees "Reply
  archived", and the row stays put — in the default Live-filtered view it should
  have disappeared. Delete behaves identically. `['reply', selectedReplyId]`
  (the deep-link fallback cache, `RepliesTab.tsx:239`) isn't invalidated either,
  so the detail pane keeps rendering the pre-archive state with the wrong
  action button.
  *Side note:* the optimistic key is 2 elements while `use-dashboard-data.ts:88`
  writes 3 (`['replies', activePromptId, showArchived]`), so the optimistic path
  is dead on the Performance tab as well — that tab is rescued only by the
  `['replies']` prefix invalidation, which does match it.

- **R2 — Nothing in `apps/web` ever marks a reply read.** — ✅ **Fixed (this
  branch).** `hooks/use-reply-read.ts`: mark-on-select (idempotent per session,
  skips the request when the cached copy is already read), plus a one-shot
  badge reset on inbox mount gated on auth. Read rows are patched in place
  rather than evicted from the Unread view — see the hook for why. 15 tests.
  **Still one-way:** the BFF has no mark-unread route, so no undo is offered;
  logged in `docs/tech-debt.md` § Reply read-state for the BFF audit.
  The BFF ships `POST /replies/{postId}/read`
  (`apps/vox-pop-api/.../replies.ts:649-677`, "Sets `readAt` so the composed view
  reports `isRead: true`") and `POST /users/badges/read`
  (`users-actions.ts:130-163`, zeroes `unreadReplyCount`). Neither appears
  anywhere in `apps/web` — grep for callers returns nothing. Consequences
  compound:
  - Every reply renders permanently bold (`ReplyListItem.tsx:198`).
  - The **Unread** option in the View filter returns the same set as **Live**,
    so a user-facing filter is silently a no-op.
  - `reply-notifications.ts:52` increments `users/{uid}.unreadReplyCount` on
    every incoming reply, and `NotificationManager.tsx:47` pushes it to
    `navigator.setAppBadge`. With no decrement path, **the installed-app badge
    only ever counts up.**
  - `BulkActionBar.tsx` implements an `onMarkRead` action — but the component is
    never imported anywhere (see § Dead code), and `ReplyListItem`'s
    `isMultiSelectMode` / `isChecked` / `onToggleCheck` props are never passed.

- **R3 — Inbox audio playback has no failure handling.**
  `ReplyFeedPanel.togglePlay` (`:125-150`) sets `playingId` optimistically, then
  swallows `play()` rejections into `console.error` (`:145-147`) without
  clearing it, and registers no `onerror`. An expired signed URL or a decode
  failure leaves the row stuck showing **Pause** with the `HairlineRipple`
  animating over silence, with no way back except clicking again.
  `PerformanceDetailPanel.togglePlay` (`:71-115`) does this properly — stale-request
  guard on a ref, `onerror` handler, `toast.error('Playback failed')`, state
  cleared on both paths. Port that implementation into the inbox; it's the
  surface people actually use.

- **R4 — Search-result highlighting drops every second match.**
  `ReplyListItem.HighlightedText` (`:53-70`) builds one `RegExp(…, 'gi')` and
  then calls `regex.test(part)` inside the `.map()`. `.test()` on a `/g` regex
  advances `lastIndex` and resumes from there on the next call, so after the
  first match the subsequent occurrences of the same term in that transcript
  fail the test and render unwrapped. Search's only visual affordance is
  unreliable, and unpredictably so. `split()` with a capture group already tells
  you which parts are matches — they're the odd indices; no `test()` needed.

### Medium

- **R5 — The reply action menu is invisible on touch, and hand-rolled.**
  `ReplyListItemMenu.tsx:57` is `opacity-0 group-hover:opacity-100`. Touch
  devices have no hover, so Archive and Delete on a reply row are permanently
  invisible on mobile — while remaining hittable, which is the worse half of
  both worlds. The menu is also a bespoke `div` dropdown rather than the shadcn
  `DropdownMenu` used in `OrgContextSwitcher` and `PromptActionMenu`: no
  Escape-to-close, no arrow-key navigation, no focus return to the trigger, no
  `aria-haspopup` / `aria-expanded`, and it dismisses on `mousedown` only (not
  on scroll, not on focus-out).

- **R6 — Delete is immediate, unconfirmed, and offers no undo.**
  Both entry points — `ReplyListItemMenu.tsx:97-101` and
  `ReplyDetailPanel.tsx:95-103` — fire straight into the mutation, and the
  success toast (`use-reply-status.ts:51`) carries no action. This is
  irreversible destruction of user-generated audio, one accidental tap away
  inside a hover menu. Minimum bar: an `AlertDialog` confirm, or an Undo action
  on the toast backed by a deferred write.

- **R7 — Search state is invisible to the URL and survives the tab reset.**
  `searchQuery` is local component state (`RepliesTab.tsx:111`). Filters *are*
  mirrored to the URL (`handleChangeFilters`, `:159-177`) but the query isn't —
  so a search view can't be shared, bookmarked, or dismissed with Back. Worse,
  the bottom-nav reset effect (`:101-106`) clears selection and scroll position
  but leaves `searchQuery` set, so tapping the Replies tab to "get back to my
  inbox" returns a filtered list with a populated search box.

- **R8 — Tab switches and filter changes are not back-navigable.**
  `switchTab` (`AppLayout.tsx:114`) and `handleChangeFilters`
  (`RepliesTab.tsx:166`) both use `history.replaceState`, overwriting the
  current entry rather than pushing. Pressing Back from the Relationships tab
  leaves the dashboard entirely instead of returning to Replies.
  `AppLayout.tsx:86` claims in a comment that every tab is
  "back-button-able" — it isn't. Meanwhile `RepliesTab` installs a `popstate`
  listener for filters (`:206-229`) that no UI action can ever trigger.

- **R9 — Reply detail never says which prompt it answers.**
  `ReplyDetailPanel` renders speaker → audio → transcription → insights →
  notes. There is no prompt title and no link back to the prompt. The list row
  carries a prompt pill, but only for accounts with 2+ prompts
  (`ReplyFeedPanel.tsx:169`) — so the context vanishes at exactly the moment the
  user drills in for detail. This is the mirror image of June's **D6** ("prompt
  detail is a dead end"), unaddressed from the other direction.

- **R10 — Audio preload warms a different URL than playback requests.**
  `ReplyListItem.tsx:116` pre-warms `enhancedAudioUrl || record.audioUrl`;
  `ReplyFeedPanel.tsx:142` plays `record.audioUrl`. For any reply that has
  enhanced audio, the entire hover/touch preload mechanism — a well-designed
  piece of work, with a shared element and a touch-fling guard — fetches bytes
  that playback never reads. The detail panel's Download link
  (`ReplyDetailPanel.tsx:175`) also prefers enhanced; the list player is the
  outlier.

- **R11 — The Download link opens a tab instead of downloading.**
  `ReplyDetailPanel.tsx:174-183` puts `download` on an `<a href>` pointing at a
  signed Cloud Storage URL — a different origin. Browsers ignore the `download`
  attribute cross-origin, so this navigates to the audio rather than saving it.
  Needs a `fetch` → `blob:` object URL, or `response-content-disposition` on
  the signed URL.

### Low

- **R12 — Row entrance animation ignores `prefers-reduced-motion`.**
  `ReplyListItem.tsx:343-348` applies `animate-in fade-in slide-in-from-left-2`
  with a per-row `animationDelay`. That's CSS, not framer-motion, and there is
  **no `prefers-reduced-motion` block anywhere** in `globals.css` or
  `packages/design-tokens/src/tokens.css`. `specs/design-system.md` §3 states
  reduced motion is honored per-component via `useReducedMotion()` — this
  component calls that hook for `HairlineRipple` but not for its own entrance.
  With `STAGGER_MAX: 600`, the last visible row also arrives up to 0.6s after
  the first.
- **R13 — "Verified User" / "Phone User"** (`ReplyDetailPanel.tsx:135`) is
  derived purely from the presence of a handle. Nothing has been verified;
  the copy asserts a trust signal the system doesn't compute.
- **R14 — `{reply.engagementScore && …}`** (`ReplyDetailPanel.tsx:213`) hides a
  legitimate score of `0`. The list row gets this right with `!= null`
  (`ReplyListItem.tsx:259`).
- **R15 — Search highlighting uses the raw query while results use the debounced
  one**, so for ~300ms after each keystroke the marks correspond to a query the
  results weren't fetched for.

---

## Shell & navigation

### High

- **S1 — `AppLayout` rewrites the URL of every non-dashboard page to
  `/?tab=replies`.** — ✅ **Fixed (this branch).** Guarded the effect on
  `isDashboard`; 5 regression tests added to `AppLayout.test.tsx`, 3 of which
  fail without the guard.
  The tab-canonicalization effect (`AppLayout.tsx:72-93`) has no `isDashboard`
  guard, and `AppLayout` is mounted in the **root** layout
  (`app/layout.tsx:88`) — so it runs on every route. On any page without a
  `?tab=` param it computes `resolved = 'replies'` and fires
  `history.replaceState(null, '', '/?tab=replies')`.

  Reproduced against the real component:

  | Route mounted | URL after mount |
  |---|---|
  | `/settings` | `/?tab=replies` |
  | `/login?redirect=%2Fsettings` | `/?redirect=%2Fsettings&tab=replies` |

  So: the address bar lies on `/settings`, `/prompts/new`, `/onboard`, and
  `/login`; refreshing or bookmarking from Settings lands on the dashboard;
  Back from Settings skips a step because the entry was overwritten; and the
  login page's `?redirect=` gets dragged onto a dashboard URL. Given how much
  care the auth work put into threading `?redirect=`, this quietly undoes part
  of it.
  *Fix:* `if (!isDashboard) return;` at the top of the effect.

- **S2 — The mobile bottom nav overlaps the list by the safe-area inset.**
  `MobileBottomNav.tsx:21` is `h-16 … pb-[env(safe-area-inset-bottom)]
  box-content` — with `box-content`, the padding is *added* to the 4rem height,
  so the nav's real height is `64px + inset`. `AppLayout.tsx:185` reserves
  exactly `pb-16` (64px). On any device with a home indicator (~34px), the
  bottom ~34px of the reply list sits behind the nav — including the last row's
  tap target and the "Load more" button.
  *Fix:* `pb-[calc(4rem+env(safe-area-inset-bottom))]` on `main`, or drop
  `box-content`.

### Medium

- **S3 — The org switcher pushes the dashboard past its own height.**
  `UnifiedDashboardClient.tsx:62-91`: an `h-full` wrapper contains the switcher
  row (`px-4 py-2 border-b`, ~44px) *plus* a tab pane that is itself `h-full`.
  Content therefore exceeds 100% by the switcher's height, and `main` is
  `overflow-hidden` — so for every multi-org user the bottom ~44px of every tab
  is clipped. The component's own docstring says it's "for the dashboard
  header"; it's rendered inside the content area instead. Move it into
  `AppHeader`, or make the wrapper `flex flex-col` with `flex-1 min-h-0` on the
  pane.

- **S4 — Sidebar and bottom-nav items are `<button>`s, not links.**
  `AppSidebar.tsx:47` and `MobileBottomNav.tsx:28` call `switchTab` on click.
  But the tabs *are* URL-addressable (`?tab=`), and `NAV_ITEMS` even carries an
  `href` for each — marked `@deprecated`. The cost: no middle-click, no
  open-in-new-tab, no URL preview on hover, no Cmd-click. Combined with **R8**
  (replaceState), tab navigation is invisible to the browser in every way a
  browser cares about.

- **S5 — The bottom nav sits on the modal z-layer.**
  `MobileBottomNav.tsx:21` uses `z-50`. `specs/design-system.md` §6 assigns 40
  to sidebars and reserves 50 for modals/dialogs/dropdowns. The nav should be
  ≤40; at 50 it competes with every sheet and dropdown for stacking order.

### Low

- **S6 — Still no user menu in the chrome.** `AppHeader` carries only "New
  Prompt" and a Settings gear; sign-out remains at `SettingsForm.tsx:847` — line
  847 of an 892-line page. (June audit flagged this; unchanged.)
- **S7 — The unread count is computed but never shown in-app.**
  `use-badge-counts.ts` maintains a live `unreadCount` from Firestore and it
  feeds only `navigator.setAppBadge`. There's no badge on the Replies tab in
  either the sidebar or the bottom nav — the one place a user would look.
  (Now unblocked — R2 added the reset path, so a nav badge would count down correctly.)

---

## Cross-panel consistency

### Medium

- **C1 — The dashboard loading skeleton doesn't match what replaces it.**
  `(dashboard)/loading.tsx` renders a `h-16` panel header (real `PanelHeader` is
  `h-12`), `px-3` rows (real rows are `px-4`), a `h-9 w-9` circular avatar per
  row (reply rows have **no** left slot — `ReplyListItem.tsx:154` reserves it
  for multi-select only), and no `ListControls` row at all (~44px). So the whole
  list shifts down and left the moment data arrives. June's **D1** identified
  layout shift on load; the two-pane geometry was fixed, the internals weren't.

- **C2 — The reply detail Back button uses the wrong breakpoint.** — ✅ **Fixed
  (this branch).** `lg:hidden` → `md:hidden`; all three panels normalized to one
  treatment (`-ml-2 p-2 rounded`, `h-5 w-5`, muted→foreground hover) and given
  destination-specific labels.
  `WorkspaceLayout` goes two-pane at `md` (768px, `:37`).
  `PersonDetailPanel.tsx:217` and `PerformanceDetailPanel.tsx:160` correctly
  hide Back at `md:hidden`. `ReplyDetailPanel.tsx:66` uses `lg:hidden` — so
  between 768px and 1023px the reply detail shows a Back arrow while the list
  is already visible beside it, where it just clears the selection. The three
  buttons also differ in padding (`p-2 -ml-2` / `p-1.5 -ml-1` / `p-1 -ml-1`) and
  icon size (`h-5` vs `h-4`), so the header's left edge jumps between tabs.

- **C3 — The Prompts tab ignores the bottom-nav reset.**
  `RepliesTab` (`:99-106`) and `PeopleClient` (`:46-53`) both subscribe to
  `resetNonce` to clear the open detail and scroll to top when their tab is
  tapped. `PerformanceTab` doesn't — it has no `resetNonce` subscription and
  passes no `scrollRef` to its list panel. Tapping Prompts in the bottom nav
  behaves differently from tapping the other two.

- **C4 — `NotesField` renders a heading its callers already rendered.** — ✅
  **Fixed (this branch).** Heading removed; the save-status row is now always
  mounted at a fixed height so the textarea doesn't jump.
  `NotesField.tsx:64` emits `<h4>Notes</h4>`, under `ReplyDetailPanel.tsx:224`'s
  "Reply Notes" `<h4>` and `PersonDetailPanel.tsx:311`'s "Notes" `<h3>`. So the
  reply pane visibly reads "Reply Notes" then "Notes", and the contact pane
  reads "Notes" twice. This is June's **D9**, still open, and it's a visual bug
  as much as an a11y one.

- **C5 — `NotesField` fails silently and loses in-flight edits.**
  A failed save is swallowed to `console.error` (`:40-42`) — and because
  `lastSaved` isn't cleared, the indicator keeps reading **"Saved"** from an
  earlier success while the current text is unsaved. Actively misleading on the
  CRM feature. Separately, the 1000ms debounce timer is destroyed on unmount
  (`:48-52`), and both callers remount the field via `key={id}` when the
  selection changes — so switching replies within a second of typing discards
  the edit with no warning.

- **C6 — Sentiment bars still hardcode Tailwind palette colors.** — ✅ **Fixed
  (this branch).** Swapped to `bg-success` / `bg-warning` / `bg-destructive` in
  both panels. *Follow-up:* `SentimentBar` and `SentimentStackedBar` remain
  near-duplicates across the two files.
  `PerformanceListPanel.tsx:187-189` and `PerformanceDetailPanel.tsx:301-313`
  use `bg-emerald-500` / `bg-amber-400` / `bg-rose-500`, a direct violation of
  `specs/design-system.md` §6. This was June's **D5**, and the tokens it asked
  for already exist: `packages/design-tokens/src/tokens.css:56-61` defines
  `--success`, `--warning`, and `--info` with dark-mode variants at `:98-103`.
  `bg-success` / `bg-warning` / `bg-destructive` would work today.

- **C7 — Contradictory prompt-row metadata persists.** — ✅ **Fixed (this
  branch).** `metaLine` is now a segment list (`PromptMetaLine`): empty segments
  are omitted, the bare `—` is gone, and the zero-reply case collapses to one
  phrase. Four tests added, incl. the `replyCount > 0` + missing `lastReplyAt`
  regression.
  `PerformanceListPanel.tsx:152-161` still renders
  `{replyCount} replies · {formatRelative(lastReply) ?? 'No replies yet'} · —`,
  so a row with 3 replies but a missing `lastReplyAt` reads
  "3 replies · No replies yet · —". June's **D2**, verbatim, still open.

- **C8 — Person activity count contradicts the total on the same screen.**
  `PersonDetailPanel` shows "Total replies: N" in Contact info (`:255`) and a
  bare count next to the **Activity** heading (`:333`) that is the length of a
  client-side filter over one 100-item inbox page, capped at 50 (`:71-88`). For
  an active contact these disagree with no explanation. Either label it
  ("Recent 50") or drop the number.

### Low

- **C9 — People search still misses `displayName`.**
  `PeopleListPanel.tsx:32-35` matches handle and phone only, and the row title
  is `profile.handle || 'Anonymous'` (`:133`) — `displayName` is never searched
  *or* shown, so a contact with a display name and no handle is an
  unsearchable "Anonymous". June's low finding, unchanged.
- **C10 — Selected rows still expose no selection state to assistive tech.**
  `DashboardListRow` renders `role="button"` with no `aria-pressed` or
  `aria-current` (`:105-124`); selection is conveyed by background and a left
  rail only. June's **D9**, unchanged.
- **C11 — The People skeleton doesn't match the People panel.**
  `PeoplePageClient.PeoplePageSkeleton` (`:97-116`) draws a **300px** list
  column with avatars; `WorkspaceLayout` renders 400/460/500px and
  `PersonListItem` has no avatar. Its detail side is a raw "Loading people..."
  string rather than the skeleton pattern used everywhere else.
- **C12 — `PerformanceDetailPanel` is statically imported** while
  `ReplyDetailPanel` and `PersonDetailPanel` are `next/dynamic` with loading
  skeletons — so one of three detail panes is in the initial bundle.

---

## Settings, modals, org context

- **M1 — The Settings avatar upload is still keyboard-inaccessible.**
  `SettingsForm.tsx:364` is a bare `<div className="… cursor-pointer"
  onClick={…}>` with no `role`, `tabIndex`, or accessible name. June's **D4**,
  unchanged. Make it a `<button>` wrapping the hidden file input's label.

- **M2 — The notification permission modal still doesn't persist dismissal.**
  `PermissionCheckModal.tsx:20` tracks `hasPrompted` in `useState` only, so
  every full page load re-prompts, 2 seconds after mount and before the user has
  received any value. June's **A4** asked for localStorage + a server pref and a
  meaningful trigger (first reply received); neither landed. The handler also
  ships an unresolved design question as a comment (`:40-43`) and a dead
  `if (granted)` branch immediately followed by an unconditional close
  (`:37-43`).

- **M3 — Switching orgs may not actually switch context, and fails silently.**
  `OrgContextSwitcher.tsx:42-47` comments "Force a hard reload to pick up new
  custom claims (claims are in the session cookie, which is refreshed on page
  load)" and then calls `router.refresh()` — a soft RSC re-render that does
  **not** re-mint the session cookie. If the claims genuinely live in the
  cookie, this is the wrong call for the stated reason. The `catch` is
  `console.error` only (`:45-47`): a failed switch is indistinguishable from a
  no-op click.

---

## Spec drift & dead code

- **`specs/design-system.md` §7 no longer describes the code.** It documents
  `PanelControls` as "search input always on the left with `flex-1`, per-panel
  affordance on the right". Search moved into `PanelHeader`
  (`PanelHeader.tsx:47`, right-aligned, `w-44 sm:w-56`) and `ListControls`
  became a `justify-end` row of selects only (`ListControls.tsx:52`). The
  current shape is arguably better — the doc just needs to catch up.
- **`specs/design-system.md` §4 documents `DashboardControls`**, which is not
  imported anywhere. Dead component, live spec section.
- **`BulkActionBar.tsx` (88 lines) is never imported**, and the multi-select
  props it needs (`isMultiSelectMode`, `isChecked`, `onToggleCheck`) are
  declared on `ReplyListItem` but never passed by `ReplyFeedPanel`. A complete
  bulk-action feature — including the mark-read action missing per **R2** — is
  built and unreachable.
- **`CLAUDE.md` says the Expo app "was removed 2026-06"**, but `apps/mobile/`
  exists in-tree (re-added by #748, "Phase-0 greenfield scaffold") with a
  working inbox tab. Worth correcting — it's the first thing an agent reads.
- **`REPLY_SORT_OPTIONS`** (`config/dashboard-controls.ts`) is exported and
  unused; `ReplyFeedPanel.tsx:183-190` documents why the Sort control was
  removed. Fine to keep, but it should reference `docs/tech-debt.md #9` from the
  config too, or it'll get re-wired by someone reading only the config.

---

## Test coverage

All 38 web test files pass (129 tests). But coverage is inverted relative to
importance — **the default landing tab is the only one with no tests at all**:

| Path | Tests |
|---|---|
| `RepliesTab`, `ReplyFeedPanel`, `ReplyListItem`, `ReplyDetailPanel`, `ReplyListItemMenu` | none |
| `use-reply-feed`, `use-reply-search`, `use-reply-status` | none |
| `PerformanceTab`, `PerformanceListPanel`, `PerformanceDetailPanel` | ✅ |
| `PeopleClient`, `PersonDetailPanel` | ✅ |
| `use-dashboard-data`, `use-url-synced-selection`, `use-authed-query` | ✅ |

R1 (cache-key mismatch), R2 (missing mark-read), and R4 (regex `lastIndex`) are
all exactly the class of bug a single render test would have caught.

---

## Prior-audit status (June 2026 dashboard findings)

| ID | Finding | Status |
|---|---|---|
| D1 | Layout shift on load | **Partial** — two-pane geometry fixed; skeleton internals still mismatch (**C1**) |
| D2 | "3 replies · No replies yet · —" | **Open** (**C7**) |
| D3 | Performance/People panels lack loading skeletons | **Fixed** — `PeoplePageClient` has one; Performance is SSR-seeded |
| D4 | Avatar upload keyboard-inaccessible | **Open** (**M1**) |
| D5 | Sentiment bars hardcode palette colors | **Open** (**C6**) — tokens now exist, so it's a one-liner |
| D6 | Prompt detail is a dead end | **Fixed** — `PerformanceDetailPanel` now lists the prompt's replies |
| D7 | Selection contrast | Not re-verified (needs a visual pass) |
| D8 | Sentiment bar is 4px and color-only | **Partial** — `role="img"` + `aria-label` added; still no inline legend in list rows |
| D9 | A11y duplications/gaps | **Open** — `NotesField` double heading (**C4**), no `aria-pressed` (**C10**) |
| — | People search misses `displayName` | **Open** (**C9**) |
| — | Back-button breakpoint drift | **Open** (**C2**) |
| A4 | Notification modal nags | **Open** (**M2**) |

---

## Done well

Worth protecting during any of the above:

- **The three-tier panel system delivers.** `PanelHeader` / `ListControls` /
  `DashboardListRow` genuinely make the three tabs read as siblings, and the
  primitive's slot API has held up as panels diverged.
- **Empty states are specific and complete** — error vs. filtered-empty vs.
  never-had-data are distinguished everywhere, with retry actions where they
  belong. `ReplyFeedPanel.tsx:208-238` is the model.
- **SSR cache seeding is carefully done.** `(dashboard)/page.tsx` seeds four
  cache keys with exactly the shapes the client hooks expect, and
  `use-reply-feed.ts:100-114` ships a dev-only warning that fires if the keys
  ever drift. That's better hygiene than most codebases apply to hydration.
- **The mobile list↔detail pane** (`WorkspaceLayout`) — still-mounted list
  underneath, `inert` while covered, swipe-to-dismiss with velocity commit, and
  genuine `useReducedMotion` handling on the framer-motion paths.
- **The audio preload strategy** in `ReplyListItem.tsx:109-139` — one shared
  media element with a documented rationale, and a touch-fling guard so
  scrolling doesn't fetch every row. (It just warms the wrong URL — **R10**.)
- **Defensive date handling** (`ReplyListItem.tsx:171-177`) catches the
  `new Date(null) → 1970` trap that most codebases miss.
- **`PerformanceDetailPanel`'s player** — stale-request ref guard, `onerror`,
  toast, teardown ordering. This is the reference implementation; **R3** is just
  asking for it to be reused.
- **The reply-count-vs-reply-list comment** (`PerformanceDetailPanel.tsx:236-242`)
  — choosing to show one number rather than two that disagree, and writing down
  why, is exactly right. **C8** is the same problem left unsolved elsewhere.

---

## Suggested fix order

1. ~~**One-line, high-blast-radius:** S1, C6, C2, C7, C4~~ — **done.**
2. **Close the write loops:** R1 (invalidate the keys the inbox actually uses)
   and R2 (call `/read`, reset the badge) — then S7 becomes worth adding.
   These two are the difference between the inbox feeling alive and feeling
   broken.
3. **Don't lose user work:** R3 (playback failure), R6 (delete confirm/undo),
   C5 (notes save failure + debounce loss).
4. **Mobile correctness:** S2 (safe-area), R5 (touch-visible action menu),
   S5 (z-index).
5. **State/URL coherence:** R7, R8, S4 — treat as one change; they're the same
   underlying decision about whether tabs are real navigation.
6. **A11y + polish batch:** M1, C10, R12, C1, C11.
7. **Housekeeping:** delete `BulkActionBar` + `DashboardControls` or wire them
   up; refresh `specs/design-system.md` §4 and §7; fix the `apps/mobile` note in
   `CLAUDE.md`.
8. **Backfill tests on the Replies path** — ideally alongside step 2, so R1/R2
   land with regression cover.
