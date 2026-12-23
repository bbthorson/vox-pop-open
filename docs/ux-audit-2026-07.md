---
status: complete
last_validated: 2026-12-23
---

# UX/UI Audit — July 2026 (apps/web, "the inbox")

> **Complete; a historical record since 2026-12-23.** Every finding is closed,
> and `docs/ux-audit-2026-12.md` is the later audit of the same app. This file
> stays at this path because code comments cite its finding ids. What changed
> after the close-out:
> - **M3:** the org switcher is back and works. The context is the `?org=` search
>   param, checked against the viewer's memberships on the server, and switching
>   is a hard navigation
>   (`apps/web/src/components/features/dashboard/active-org.tsx`). The
>   `ORG_SWITCHER_ENABLED` flag described below is gone.
> - **The `--accent` / `--accent-foreground` residual** (under D7) is resolved by
>   the workspace recolor: dark text on the accent now computes to about 7.6:1
>   in light mode and 5.0:1 in dark.
> - **Two leftovers are still in the code.** `parseAllowedOrigins` still falls
>   back to `http://localhost:9002` in the BFF and telephony (L1), and the unused
>   multi-select props survive on `ReplyListItem` and `ReplyList`.

> **Closed out 2026-11-07.** R15, S3, S6, S7, C3, C8, C12's successor and D8
> are fixed; R11's fallback turned out to have been fixed on 2026-11-06 by
> #1126. **M3 is closed by hiding the switcher**: `POST /users/switch-org`
> never persists a choice, so the control did nothing (see M3).

> **Re-validated 2026-11-06.** Every finding without a ✅ was re-checked against
> the tree. The 2026-09-21 summary below had two problems: it still listed R13,
> fixed on 2026-09-23, and it missed a set of findings that never got a status
> marker at all. Of those, **L2, the `specs/design-system.md` §7 drift and
> `REPLY_SORT_OPTIONS` turned out to be fixed** and are now marked. R11 and C3
> are half fixed. **S3, S6, S7, C8 and M3 are still open**, and their line
> citations were re-resolved.
>
> **What is open as of 2026-11-06,** none of it high severity:
> - Inbox: **R11's fallback** (no mp3 rendition → the button navigates to the
>   raw audio), **R15** (highlight uses the raw query).
> - Shell: **S3** (org switcher clips the tab pane), **S6** (no user menu),
>   **S7** (no in-app unread badge).
> - Cross-panel: **C3** (Prompts tab does not scroll to top on reset), **C8**
>   (unlabelled Activity count), **C12's successor** (`PromptsTab` statically
>   imports its detail panel).
> - Org context: **M3** (soft refresh, silent failure).
> - June carry-over: **D8** (no inline sentiment legend in list rows).
>
> **Re-validated 2026-09-21.** Every open finding below was re-checked against
> the tree. **R12, C10, C1, C11 and R14 were fixed in that pass;** C4, C9 and M1
> turned out to have been fixed earlier without this document being updated, and
> C12's subject no longer exists. Three paths had moved and are corrected
> inline.
>
> **What was still open then:** R13 and R15 (reply detail copy and state), C12's
> successor (`PromptsTab` statically imports its detail panel), and D8 (no
> inline sentiment legend in list rows). Nothing high-severity remains; the
> write-path cluster that motivated this audit is entirely closed, as is the
> a11y + polish batch.
>
> **Note on paths:** the reply components moved from
> `apps/web/src/components/features/reply/` to
> `apps/web/src/components/features/dashboard/` after this audit was written.
> Line numbers in findings closed before 2026-09-21 are as-of-July and were not
> re-resolved.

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
  **No longer one-way (2026-08-05):** the BFF grew `DELETE /replies/{postId}/read`
  and the row menu offers **Mark unread** on any read reply.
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

- **R3 — Inbox audio playback has no failure handling.** — ✅ **Fixed (this
  branch).** Extracted to `hooks/use-audio-playback.ts` and adopted by *both*
  panels, so there is one player rather than a good copy and a bad one. 11 tests.
  `ReplyFeedPanel.togglePlay` (`:125-150`) sets `playingId` optimistically, then
  swallows `play()` rejections into `console.error` (`:145-147`) without
  clearing it, and registers no `onerror`. An expired signed URL or a decode
  failure leaves the row stuck showing **Pause** with the `HairlineRipple`
  animating over silence, with no way back except clicking again.
  `PerformanceDetailPanel.togglePlay` (`:71-115`) does this properly — stale-request
  guard on a ref, `onerror` handler, `toast.error('Playback failed')`, state
  cleared on both paths. Port that implementation into the inbox; it's the
  surface people actually use.

- **R4 — ~~Search-result highlighting drops every second match.~~** — ❌
  **WITHDRAWN 2026-07-25. This finding was wrong; the code was correct.**
  The claim was that `regex.test(part)` inside `HighlightedText`'s `.map()`
  leaks `lastIndex` between calls and so skips every second occurrence. The
  `/g` statefulness is real, but it is self-correcting in this exact
  arrangement: **`.test()` resets `lastIndex` to 0 whenever it fails**, and
  `String.split` with a capturing group guarantees the separator parts never
  contain the search term. So every separator fails, resets the index, and each
  match part is then tested from position 0 and correctly returns `true`.

  Verified directly against the original implementation before withdrawing:

  | input | term | highlighted |
  |---|---|---|
  | `foo bar foo baz foo` | `foo` | `foo`, `foo`, `foo` |
  | `abab` | `ab` | `ab`, `ab` |
  | `Foo and foo and FOO` | `foo` | `Foo`, `foo`, `FOO` |

  This was a pattern-match on a familiar regex footgun without tracing the
  control flow, and it should have been checked before being written down.
  The code has since been changed to index the odd parts anyway — simpler, one
  less regex execution per part, and it doesn't rest on the reset-on-failure
  subtlety — but that is a readability change, **not** a bug fix. Characterization
  tests now pin the behaviour in `ReplyListItem.test.tsx`.

### Medium

- **R5 — The reply action menu is invisible on touch, and hand-rolled.** — ✅
  **Fixed (this branch).** Hover-to-reveal is now scoped to pointers that
  actually hover (`[@media(hover:hover)]:opacity-0` +
  `[@media(hover:hover)]:group-hover:opacity-100`), so coarse-pointer devices
  get a persistently visible trigger while the desktop row stays uncluttered;
  it also stays visible while focused or open. Rebuilt on Radix
  `DropdownMenu`, which brings Escape, arrow-key navigation, focus return and
  `aria-haspopup`/`aria-expanded` for free. Because Radix portals its content at
  `z-50`, the open state no longer has to be lifted into `ReplyListItem` — the
  `menuOpen` state and the `z-30` row hack it existed to drive are both gone.
  12 tests; the three touch-visibility ones fail against the old styling.
  Compilation of the arbitrary variants verified against a production build.
  `ReplyListItemMenu.tsx:57` is `opacity-0 group-hover:opacity-100`. Touch
  devices have no hover, so Archive and Delete on a reply row are permanently
  invisible on mobile — while remaining hittable, which is the worse half of
  both worlds. The menu is also a bespoke `div` dropdown rather than the shadcn
  `DropdownMenu` used in `OrgContextSwitcher` and `PromptActionMenu`: no
  Escape-to-close, no arrow-key navigation, no focus return to the trigger, no
  `aria-haspopup` / `aria-expanded`, and it dismisses on `mousedown` only (not
  on scroll, not on focus-out).

- **R6 — ~~Delete is immediate, unconfirmed, and offers no undo.~~
  Delete was a dead button.** — ✅ **FIXED 2026-07-25 (Delete removed).**
  **The severity framing was wrong.** The finding called this "irreversible
  destruction of user-generated audio, one accidental tap away" and asked for
  an `AlertDialog` confirm or an undo toast. In fact **no delete has ever
  succeeded**: the BFF's `PATCH /replies/{postId}/status` types its body as
  `z.enum(['live', 'archived'])`
  (`apps/vox-pop-api/src/adapters/inbound/rest/replies.ts:626`), so `'deleted'`
  was rejected at validation with a 400 — pinned by an existing BFF test,
  `'400s an invalid status without checking ownership'`, which was passing the
  whole time. `packages/bff-client/client.ts:205` throws `ApiError` on non-2xx.

  So the real behaviour of both entry points was: row vanishes (optimistic
  eviction) → 400 → `onError` restores the snapshot → row reappears → generic
  "Failed to update reply status". A confirm dialog or an undo toast would each
  have been guarding a no-op.

  **Fix: the action was removed rather than made safe.** Archive is the genuine
  triage action — it hides the reply from the default inbox, and it's
  reversible. The client-side status union is now `'live' | 'archived'` end to
  end (`use-reply-status.ts`, `reply-cache.ts`, and the whole `onStatusChange`
  prop chain), so the dead value is unrepresentable rather than merely unused.
  Selection now survives archiving too: the previous code cleared the detail
  pane on delete, and with delete gone there's no case where the open reply
  becomes unreachable.

  Real deletion — actually destroying the audio — means deleting the Antiphony
  post, which is platform-tier work in the `bbthorson/antiphony` repo.
  **DROPPED 2026-08-05 (product owner): archiving is the triage action, and
  reply deletion is closed rather than deferred** — don't re-add a Delete
  action to any reply surface. The soft-delete alternative is dropped on the
  same call (it would be a second name for Archive). Decision recorded in
  [`docs/tech-debt.md` § Recorded decisions](tech-debt.md#recorded-decisions);
  full narrative in
  [the archive](archive/tech-debt-resolved-2026H1.md#reply-deletion---closed-2026-08-05-as-dropped-archive-only).
  R2's mark-unread gap, flagged here alongside it, **shipped 2026-08-05 (#806)**.

  Related, not fixed here: the unreferenced `BulkActionBar.tsx` carries an
  `onDelete` prop wired to nothing — see the dead-code section below.

- **R7 — Search state is invisible to the URL and survives the tab reset.** —
  ✅ **FIXED 2026-07-25.** `searchQuery` was local component state, so a search
  view couldn't be shared, bookmarked, or survive a refresh; and the bottom-nav
  reset effect cleared selection and scroll but left the query set, so tapping
  Replies to "get back to my inbox" handed back a filtered list with a full
  search box.

  *Fix:* `?q=` is now seeded from the server (`page.tsx` →
  `UnifiedDashboardClient` → `RepliesTab`, the same path the filters already
  took), mirrored on every keystroke, restored on `popstate`, and cleared by
  the tab-tap reset (`switchTab` also strips it from the URL).

  **One deliberate departure from the finding.** R7 asked for the search to be
  "dismissed with Back", which implies pushing a history entry. Search is typed
  a character at a time — pushing per keystroke would bury the previous real
  view under a dozen entries and turn Back into a slow backspace. So `q` is
  written with `replaceState`: shareable, bookmarkable and refresh-proof (the
  parts that matter) without wrecking the back button. Back still dismisses a
  search when the entry underneath it is a genuinely different view, which is
  the case that reads as "dismiss".

- **R8 — Tab switches and filter changes are not back-navigable.** — ✅
  **FIXED 2026-07-25.** Both `switchTab` and `handleChangeFilters` used
  `replaceState`, so Back from Relationships left the dashboard entirely
  instead of returning to Replies — while a comment in `AppLayout` claimed
  every tab was "back-button-able".

  *Fix:* a tab switch and a filter change each `pushState`. Two things had to
  come with that:
  - **Re-tapping the active tab still replaces.** `switchTab` also fires on a
    re-tap (that's how a tab resets to its list), and pushing there would stack
    duplicate entries and make Back look dead. It compares against the URL —
    the current history entry — rather than React state.
  - **`AppLayout` grew a `popstate` listener.** Its tab effect only re-ran on
    `pathname`, which doesn't change when history moves within `/`, so a Back
    that restored `?tab=replies` would have left the Relationships tab
    rendered against a Replies URL. Legacy aliases resolve on the way back too.

  URL canonicalization on landing stays `replaceState` on purpose: it's cleanup
  of the entry the user already landed on, and pushing would let Back
  re-canonicalize in a loop.

  *One correction to the finding:* it says `RepliesTab`'s filter `popstate`
  listener is one "no UI action can ever trigger". It did fire — selection
  already used `pushState` via `useUrlSyncedSelection`, so any Back ran it. The
  accurate statement is that it could never observe a *change*: with filters
  written by `replaceState`, no two history entries could differ by a filter,
  so it ran and always found nothing to restore. Pushing filter changes is what
  gives it something to do.

- **R9 — Reply detail never says which prompt it answers.** — ✅ **Fixed
  2026-07-25.** The pane now opens with a "Reply to *&lt;prompt title&gt;*"
  context line linking to `/?tab=prompts&promptId=…`. `RepliesTab` resolves the
  title from the `promptsById` map it already builds for the list pill, but
  passes it **unconditionally** — single-prompt accounts get the line too,
  because the detail pane is where a cold deep link lands. When the prompt isn't
  in the map (a deep link past `initialPrompts`) the line falls back to
  "Untitled prompt" and still links out. Three tests.
  `ReplyDetailPanel` renders speaker → audio → transcription → insights →
  notes. There is no prompt title and no link back to the prompt. The list row
  carries a prompt pill, but only for accounts with 2+ prompts
  (`ReplyFeedPanel.tsx:169`) — so the context vanishes at exactly the moment the
  user drills in for detail. This is the mirror image of June's **D6** ("prompt
  detail is a dead end"), unaddressed from the other direction.

- **R10 — Audio preload warms a different URL than playback requests.** — ✅
  **Fixed (this branch).** `lib/reply-audio.ts` `preferredAudioUrl()` is now the
  single policy, used by the preload and both players.
  `ReplyListItem.tsx:116` pre-warms `enhancedAudioUrl || record.audioUrl`;
  `ReplyFeedPanel.tsx:142` plays `record.audioUrl`. For any reply that has
  enhanced audio, the entire hover/touch preload mechanism — a well-designed
  piece of work, with a shared element and a touch-fling guard — fetches bytes
  that playback never reads. The detail panel's Download link
  (`ReplyDetailPanel.tsx:175`) also prefers enhanced; the list player is the
  outlier.

- **R11 — The Download link opens a tab instead of downloading.** — ✅
  **Fixed 2026-11-06 (#1126), recorded 2026-11-07.** The `original` fallback
  now goes through `/api/v1/media/{token}` too, so both formats save with
  `Content-Disposition: attachment` and a name whose extension matches the
  bytes (`resolveReplyDownload` in `apps/vox-pop-api/src/lib/reply-download.ts`).
  What follows is the 2026-11-06 half-fixed note, kept for the record.
  **Half fixed (found 2026-11-06).** The button now calls
  `GET /api/v1/replies/{id}/download`
  (`apps/web/src/components/features/dashboard/panels/ReplyDetailPanel.tsx`).
  When an mp3 rendition is ready, that route hands back a BFF
  `/api/v1/media/{token}` URL that streams it with `Content-Disposition:
  attachment` and a composed filename, and the file saves. **The fallback still
  has the original bug.** With no rendition ready (Antiphony rejects the
  source, the readiness probe fails, or `ANTIPHONY_RENDITIONS` is unset, which
  is every local stack), the route returns the raw cross-origin Antiphony URL
  with `format: 'original'` and no header
  (`apps/vox-pop-api/src/lib/reply-download.ts:94-96`). The panel clicks an
  anchor to it, the browser ignores `download` cross-origin, and because the
  anchor has no `target` the dashboard tab itself navigates to the audio.
  The panel's comment says the browser "names the file from the URL"; it does
  not. Fix: stream the original through the media route too, so both formats
  take one path.
  Was: `ReplyDetailPanel.tsx:174-183` put `download` on an `<a href>` pointing at a
  signed Cloud Storage URL — a different origin. Browsers ignore the `download`
  attribute cross-origin, so this navigates to the audio rather than saving it.
  Needs a `fetch` → `blob:` object URL, or `response-content-disposition` on
  the signed URL.

### Low

- **R12 — Row entrance animation ignores `prefers-reduced-motion`.** — ✅
  **Fixed 2026-09-21.** The wrapper in
  `apps/web/src/components/features/dashboard/ReplyListItem.tsx` now drops the
  `animate-in` classes *and* the inline `animationDelay` when `reducedMotion` is
  set. Both halves were needed: `fill-mode: both` holds a pre-animation row
  invisible, so clearing the classes while keeping the delay would have blanked
  the row for up to `STAGGER_MAX` ms — worse than the original bug. Three tests
  in `ReplyListItem.test.tsx` pin it, including that an unresolved
  `useReducedMotion()` (which returns `null`) animates rather than blanking the
  list on first paint.
  Was: `animate-in fade-in slide-in-from-left-2` with a per-row
  `animationDelay` — CSS, not framer-motion, so the `useReducedMotion()` the
  component already called for `HairlineRipple` did not suppress it, and there
  is still **no `prefers-reduced-motion` block** in `globals.css` or
  `packages/design-tokens/src/tokens.css` to catch it globally.
- **R13 — "Verified User" / "Phone User"** (`ReplyDetailPanel.tsx:135`) is
  derived purely from the presence of a handle. Nothing has been verified;
  the copy asserts a trust signal the system doesn't compute. — ✅ **Fixed
  2026-09-23.** The line now says what identifies the person ("Vox Pop account"
  or "Phone number") and claims no verification either way.
- **R14 — `{reply.engagementScore && …}`** hides a legitimate score of `0`. — ✅
  **Fixed 2026-09-21.** Both the pill and the section's own guard now compare
  against null, matching what `ReplyListItem` always did. The section guard
  mattered as much as the pill: a reply whose only insight was a zero score lost
  the entire Insights block, not just the number. The two string fields keep
  truthiness deliberately, so an empty string still renders no pill. Four tests
  in `ReplyDetailPanel.test.tsx`, including that an *absent* score stays absent
  — a `>= 0` or `?? 0` "fix" would pass the zero case while inventing a score
  for every un-enriched reply.
- **R15 — Search highlighting uses the raw query while results use the debounced
  one**, so for ~300ms after each keystroke the marks correspond to a query the
  results weren't fetched for. — ✅ **Fixed 2026-11-07.** `useReplySearch`
  returns `searchedQuery` (the debounced query its results were fetched for),
  and `ReplyFeedPanel` highlights with that rather than the input's value.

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

- **S2 — The mobile bottom nav overlaps the list by the safe-area inset.** — ✅
  **FIXED 2026-07-25.** The arithmetic in this finding was right, with one
  correction: **the bug is latent, not live.** `env(safe-area-inset-*)` only
  reports a non-zero value when the viewport meta opts in with
  `viewport-fit=cover`; without it the browser insets the layout viewport
  itself and the inset reads as 0. This app doesn't set it — verified against
  the served HTML, which is
  `<meta name="viewport" content="width=device-width, initial-scale=1"/>`
  (`apps/web/src/app/layout.tsx` has no `viewportFit`). So the nav's padding
  was inert and the two sides agreed at 64px *by accident*. The trap was armed
  and waiting for whoever adds `viewport-fit=cover` as PWA polish.

  Measured both ways in Chromium, forcing a 34px inset (desktop reports none).
  Pre-fix markup, exactly as the finding predicted:

  | | nav real height | `main` reserves | list overhang |
  |---|---|---|---|
  | before (`h-16` + `box-content`, `pb-16`) | 99px | 64px | **35px behind the nav** |
  | after (shared `--mobile-nav-height`) | 98px | 98px | 0 |

  *Fix applied:* a single `--mobile-nav-height:
  calc(4rem + env(safe-area-inset-bottom))` in `globals.css`, read by both
  sides — the nav sizes itself with it (border-box, so the inset padding is
  carved out of the total rather than added to it) and `main` reserves the same
  variable. Neither the flat `pb-16` nor `box-content` survives, and the two
  can no longer drift. Pinned by paired tests in `MobileBottomNav.test.tsx` and
  `AppLayout.test.tsx`. Zero visual change today; correct under either viewport
  setting. The button row is now 63px rather than 64px — border-box counts the
  1px `border-t` inside the height, which is what a plain bordered `h-16` nav
  always did — still well clear of the 44px minimum tap target.

  **Before turning on `viewport-fit=cover`:** the bottom is now handled, but
  nothing handles the *top*. `AppHeader` would slide under the status bar and
  notch, and it has no `env(safe-area-inset-top)` padding. That's the remaining
  work for going edge-to-edge, and it needs real-device testing.

### Medium

- **S3 — The org switcher pushes the dashboard past its own height.** — ✅
  **Fixed 2026-11-07.** `UnifiedDashboardClient` is now a `flex flex-col`
  column: the switcher row is `shrink-0` and each tab pane is `min-h-0 flex-1`,
  so the pane takes what the row leaves instead of a full 100% below it.
  Was: **still open 2026-11-06,** now at
  `apps/web/src/components/features/dashboard/UnifiedDashboardClient.tsx:102-110`.
  `UnifiedDashboardClient.tsx:62-91` (as of July): an `h-full` wrapper contains the switcher
  row (`px-4 py-2 border-b`, ~44px) *plus* a tab pane that is itself `h-full`.
  Content therefore exceeds 100% by the switcher's height, and `main` is
  `overflow-hidden` — so for every multi-org user the bottom ~44px of every tab
  is clipped. The component's own docstring says it's "for the dashboard
  header"; it's rendered inside the content area instead. Move it into
  `AppHeader`, or make the wrapper `flex flex-col` with `flex-1 min-h-0` on the
  pane.

- **S4 — Sidebar and bottom-nav items are `<button>`s, not links.** — ✅
  **FIXED 2026-07-25.** Both navs now render `<Link>` anchors carrying the
  tab's real URL, with a shared `shouldHandleNavClick` helper
  (`src/lib/nav-click.ts`) intercepting only the plain left-click. Cmd/Ctrl-,
  shift- and alt-clicks, an explicit `target`, and any already-prevented event
  all fall through to the browser; middle-click needs no case because browsers
  fire `auxclick`, not `click`. `prefetch={false}` — prefetching the RSC
  payload for a route we deliberately never navigate to is pure waste.

  Plain clicks still go through `switchTab` rather than the Next router,
  because `router.push` would re-execute the page's server component and
  refetch the whole dashboard when all that changed is which client tab
  renders.

  *One correction to the finding:* the `@deprecated` hrefs were
  `/dashboard?tab=…`, and `(dashboard)` is a route *group* — the parentheses
  are stripped, so the dashboard is served at `/`. That looks like a dead link,
  and this audit initially recorded it as one. It wasn't: `next.config.ts` keeps
  a legacy `/dashboard → /` 307 (verified: `status 307 -> /`). Repointing the
  hrefs at `/` saves a redirect hop on every new-tab open; it did not fix a
  404.

- **S5 — The bottom nav sits on the modal z-layer.** — ✅ **Fixed 2026-07-25.**
  Now `z-40`, the sidebar tier it shares with `AppSidebar` (the two are mutually
  exclusive at `md`). Asserted in `MobileBottomNav.test.tsx`.
  `MobileBottomNav.tsx:21` uses `z-50`. `specs/design-system.md` §6 assigns 40
  to sidebars and reserves 50 for modals/dialogs/dropdowns. The nav should be
  ≤40; at 50 it competes with every sheet and dropdown for stacking order.

### Low

- **S6 — Still no user menu in the chrome.** `AppHeader` carries only "New
  Prompt" and a Settings gear. (June audit flagged this.) — ✅ **Fixed
  2026-11-07.** The gear became an account menu with Settings and Log out
  (subsequently simplified on 2026-12-03 back to a direct `/settings` link in
  `apps/web/src/components/layout/AppHeader.tsx`, keeping Log out on the
  settings hub). Was: **Still open
  2026-11-06, but less buried:** `SettingsForm.tsx` is gone, and "Log out" is
  now on the settings hub
  (`apps/web/src/components/features/user/settings/SettingsHub.tsx:120`), not
  at line 847 of an 892-line page. It is still two clicks from anywhere.
- **S7 — The unread count is computed but never shown in-app.**
  `apps/web/src/hooks/use-badge-counts.ts` derives `unreadCount` from the
  profile's `unreadReplyCount` (it read Firestore in July), and it feeds only
  `navigator.setAppBadge` and the notification-permission prompt. **Still open
  2026-11-06.** There's no badge on the Replies tab in
  either the sidebar or the bottom nav — the one place a user would look.
  (Now unblocked — R2 added the reset path, so a nav badge would count down correctly.)
  — ✅ **Fixed 2026-11-07.** A coral count pill (`NavUnreadBadge`, `99+` cap)
  sits on Inbox in both the sidebar and the bottom nav, with the count in the
  item's accessible name. The navs render above the auth scope, so
  `NotificationManager` publishes the count through `lib/nav-unread-count.ts`
  rather than each nav fetching it. Fixing it exposed a second bug: the badge
  was cleared on the inbox's *mount*, and the dashboard mounts every tab at
  once, so it cleared on every load and never again. `useClearUnreadBadgeWhileViewing`
  now clears each time the Inbox comes into view and zeroes the cached count at
  once.

---

## Cross-panel consistency

### Medium

- **C1 — The dashboard loading skeleton doesn't match what replaces it.** — ✅
  **Fixed 2026-09-21**, together with C11 — they were the same bug in two
  places. Both panes now come from a shared
  `apps/web/src/components/layout/PaneSkeleton.tsx`, whose header *is*
  `PanelHeader` and whose width comes from being rendered inside
  `WorkspaceLayout`. The geometry is derived rather than copied, so the next
  change to a panel carries the skeleton with it instead of silently desyncing
  it. The rows are the `p-4 space-y-3` + `h-16` blocks `ReplyFeedPanel` already
  draws for its own in-flight state — matching the skeleton's actual successor,
  which is usually that panel-level skeleton rather than the loaded rows.
  Was: a `h-16` panel header (real `PanelHeader` is `h-12`), `px-3` rows (real
  rows are `px-4`), and a `h-9 w-9` circular avatar per row that no list row has
  ever rendered — neither `ReplyListItem` nor `PersonListItem` passes a
  `leftSlot`. So the list shifted down and left the moment data arrived. June's
  **D1**, whose two-pane geometry was fixed and whose internals were not.
  *The original finding also called for a missing `ListControls` row; that is
  obsolete — `ListControls` was folded into `PanelHeader`'s slots, so the real
  panel has no second row either and the skeleton correctly has none.*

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
  — **Half fixed (found 2026-11-06).** `PromptsTab.tsx` (the renamed
  `PerformanceTab`) now subscribes to `resetNonce` and clears the open prompt.
  It still passes no `scrollRef`, so a tap does not scroll the list to the top
  the way `RepliesTab` does. — ✅ **Fixed 2026-11-07.** `PromptListPanel` takes
  a `scrollRef`, and `PromptsTab` scrolls it to the top on the reset.

- **C4 — `NotesField` renders a heading its callers already rendered.** — ✅
  **Fixed (this branch).** Heading removed; the save-status row is now always
  mounted at a fixed height so the textarea doesn't jump.
  `NotesField.tsx:64` emits `<h4>Notes</h4>`, under `ReplyDetailPanel.tsx:224`'s
  "Reply Notes" `<h4>` and `PersonDetailPanel.tsx:311`'s "Notes" `<h3>`. So the
  reply pane visibly reads "Reply Notes" then "Notes", and the contact pane
  reads "Notes" twice. This is June's **D9**, still open, and it's a visual bug
  as much as an a11y one.

- **C5 — `NotesField` fails silently and loses in-flight edits.** — ✅ **Fixed
  2026-07-25.** The three states collapsed into one `SaveState`, so a failure
  can no longer coexist with a stale "Saved": the row turns destructive, reads
  "Couldn't save", and offers **Retry**. The debounce now writes the in-flight
  text to a `pendingRef`, and an unmount-scoped effect flushes it
  fire-and-forget through an `onSaveRef` — still bound to the *old* reply id,
  which is the row the text belongs to. Backing an edit out to `initialValue`
  clears the pending slot so nothing stale gets re-sent. Six tests.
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
  — **Still open 2026-11-06.** The cap is now a named, commented constant
  (`ACTIVITY_PAGE_SIZE = 50`, `PersonDetailPanel.tsx:51`), but the heading
  still shows a bare `replies.length` (`:406-410`) beside "Total replies"
  (`:326`). — ✅ **Fixed 2026-11-07.** When the timeline holds fewer replies
  than the contact's total, the heading reads "Latest N of M".

### Low

- **C9 — People search still misses `displayName`.** — ✅ **Fixed before
  2026-09-21** (found already closed during re-validation; not recorded at the
  time). The match rule and the comparator moved to
  `packages/shared/types/people.ts` alongside `personLabel`, which resolves
  `viewerDisplayName → profile.displayName → profile.handle → "Anonymous"`.
  `matchesPersonQuery` searches the *rendered label*, so sort, search and
  display agree by construction — and apps/mobile, which renders the same
  roster from the same endpoint, inherits it. `personLabelOrEmpty` keeps the
  "Anonymous" placeholder out of both sorting and matching, since it is not
  something the user typed.
- **C10 — Selected rows still expose no selection state to assistive tech.** —
  ✅ **Fixed 2026-09-21.** `DashboardListRow` now sets `aria-current={true}` on
  the selected row. `aria-current` rather than `aria-pressed` because these rows
  are not toggles — they mark the one item whose detail pane is open, which is
  what `aria-current` is defined for, and it stays absent on the other rows
  where `aria-pressed` would make every row in a long list announce a state. A
  row with no `onSelect` is left alone entirely: it already drops `role` and
  `tabIndex`, so claiming currency would describe a widget that isn't there.
  Three tests in `DashboardListRow.test.tsx` cover all three cases.
  Was: `role="button"` with neither attribute, selection conveyed by background
  and left rail only. June's **D9**.
- **C11 — The People skeleton doesn't match the People panel.** — ✅ **Fixed
  2026-09-21** with C1. `PeoplePageSkeleton` now renders the same
  `WorkspaceLayout` + `PaneSkeleton` pair the real page does, so the width is
  the layout's rather than a number copied beside it, the phantom avatars are
  gone, and the detail side shows the skeleton pattern instead of a bare
  string.
  Was: a **300px** list column with avatars against `WorkspaceLayout`'s
  400/460/500 and a `PersonListItem` that has none, plus a raw "Loading
  people..." on the detail side.
- **C12 — `PerformanceDetailPanel` is statically imported** while
  `ReplyDetailPanel` and `PersonDetailPanel` are `next/dynamic` with loading
  skeletons — so one of three detail panes is in the initial bundle. —
  ⚠️ **Subject gone, finding reincarnated (2026-09-21).**
  `PerformanceDetailPanel` no longer exists; the Performance tab became Prompts.
  But the same asymmetry survived the rename: `RepliesTab.tsx` and
  `PeopleClient.tsx` both use `next/dynamic`, while `PromptsTab.tsx:19`
  statically imports `PromptDetailPanel`. Still one of three detail panes in the
  initial bundle — re-file against the new name rather than closing.
  — ✅ **Fixed 2026-11-07.** `PromptsTab` loads `PromptDetailPanel` through
  `next/dynamic` with `DetailPaneSkeleton`, like the other two tabs.

---

## Settings, modals, org context

- **M1 — The Settings avatar upload is still keyboard-inaccessible.** — ✅
  **Fixed (settings cleanup, 2026-09-13).** Was a bare `<div className="…
  cursor-pointer" onClick={…}>` with no `role`, `tabIndex`, or accessible name —
  June's **D4**, carried unchanged through two audits. It is now a real
  `<button type="button">` in
  `ProfileSettings.tsx` with an `aria-label` that names the action ("Upload a
  profile photo" / "Change profile photo"), a visible focus ring, and the hover
  overlay also revealed on `:focus-visible`. The hidden `<input type="file">`
  moved out to be a sibling rather than a child, so a click on the button is not
  re-dispatched into it; its `accept` is now the shared `AVATAR_MIME_TYPES` list
  instead of `image/*`, which had let a phone offer a HEIC the endpoint then
  refused.

- **M2 — The notification permission modal still doesn't persist dismissal.** —
  ✅ **Fixed (tabs cleanup, 2026-09-14).** `hasPrompted` was `useState` only, so
  every full page load re-prompted 2 seconds after mount, before the user had
  received any value. Confirmed live while auditing the tabs: the modal's overlay
  intercepted the first click on the dashboard, in automation exactly as it would
  for a user.

  June's **A4** asked for persistence plus a meaningful trigger (first reply
  received). Both landed, the second without a new fetch — `useBadgeCounts` is
  already polled by this layout, so the modal now waits for `unreadCount > 0` and
  a brand-new account with no replies is never asked. "Not now" writes to
  `localStorage` and is honoured for good, with every access guarded so a private
  window degrades to session-scoped suppression rather than throwing. The dead
  `if (granted)` branch and the unresolved design question in the comment are
  both gone.

  Not done: the **server-side** preference half of A4. Dismissal is still
  per-browser, so the same user on a second device is asked again — once.

- **M3 — Switching orgs may not actually switch context, and fails silently.**
  `OrgContextSwitcher.tsx:42-47` comments "Force a hard reload to pick up new
  custom claims (claims are in the session cookie, which is refreshed on page
  load)" and then calls `router.refresh()` — a soft RSC re-render that does
  **not** re-mint the session cookie. If the claims genuinely live in the
  cookie, this is the wrong call for the stated reason. The `catch` is
  `console.error` only (`:45-47`): a failed switch is indistinguishable from a
  no-op click. — **Still open 2026-11-06,** unchanged at
  `apps/web/src/components/features/dashboard/OrgContextSwitcher.tsx:42-46`.
  Org scoping is `specs/organizations.md`'s, so fix this with that work rather
  than on its own.
  — ✅ **Closed 2026-11-07 by hiding the switcher.** Worse than the audit said:
  `POST /users/switch-org` only checks membership and returns the org map; it
  never stores a selection or re-mints the session, so no reload of any kind
  could pick up a new context (the handler's own note in
  `apps/vox-pop-api/src/adapters/inbound/rest/users-actions.ts`). Nothing is
  scoped by org yet, so the control changed nothing. `UnifiedDashboardClient`
  now keeps it behind `ORG_SWITCHER_ENABLED = false`; the flag's comment and
  `OrgContextSwitcher`'s docblock list what turning it back on requires.

---

## Confirmed in-browser (2026-07-25)

A full-stack browser pass (`npm run dev:stack` + Playwright, Antiphony **stub**
fixture data — not a real Antiphony instance).

**Verified working:**

- **S1** — `/settings` stays `/settings`; the bare dashboard canonicalizes to
  `?tab=replies`. The regression is genuinely fixed in a real browser.
- **C6** — the semantic tokens resolve, and unlike the palette values they
  replaced they now adapt to the theme:

  | | light | dark |
  |---|---|---|
  | `bg-success` | `rgb(39,176,125)` | `rgb(51,204,148)` |
  | `bg-warning` | `rgb(245,159,10)` | `rgb(246,170,40)` |
  | `bg-destructive` | `rgb(239,68,68)` | `rgb(187,43,43)` |

  (The seed fixture carries no `sentimentBreakdown`, so no bar renders; the
  markup was reconstructed in-page to read the computed colours.)
- **C7** — prompt rows read `No replies yet` alone. No `· —`, no contradiction.
- **R3** — with media requests forced to fail, the row reverts to **Play** in
  ~500ms and toasts "Playback failed"; a second click fires a fresh attempt
  rather than being swallowed as a toggle-off.

**D7 — selection contrast (June finding).** — ✅ **Fixed (this branch).**
`DashboardListRow` uses `bg-accent` for the selected row, which resolves to the
full-saturation golden orange `rgb(255,149,0)` (`--accent: 35 100% 50%`). The
title survives at 8.13:1, but everything in the `metaLine` and the prompt pill
is `text-muted-foreground` — `rgb(100,116,139)` — for **2.16:1**, well under the
4.5:1 AA threshold for text at this size. Selection currently makes a row's
metadata *harder* to read than when it's unselected. Worth solving at the
primitive.

*Fixed* by tinting rather than filling: selection is now `bg-accent/15` and
hover `bg-accent/10` (hover deliberately lighter, so it never outweighs the
selection beneath it). Pairing `text-accent-foreground` — shadcn's intended
partner for `bg-accent` — was rejected on measurement: white on this accent is
**2.20:1**, marginally worse than what it replaced. Measured against
`--surface-raised`:

| background | light | dark |
|---|---|---|
| unselected baseline | 4.76 | 6.99 |
| `bg-accent/10` (hover) | 4.38 | 5.85 |
| `bg-accent/15` (selected) | 4.22 | 5.28 |
| `bg-accent` (before) | **2.16** | **1.35** |

Dark mode was far worse than the light-mode number that prompted this — 1.35:1,
effectively unreadable. Light-mode selection still sits just under 4.5 because
`--muted-foreground` on plain white is only 4.76 before any tint; closing that
is an app-wide token change, noted below.

**Residual, not fixed — `--accent` / `--accent-foreground` are not a usable
pair.** shadcn's `dropdown-menu`, `select` and `dialog` all use
`bg-accent text-accent-foreground` for focus/hover, which here is white on
`rgb(255,149,0)` = **2.20:1**. Every focused dropdown and select item in the app
has that contrast. Fixing it means changing `--accent-foreground` (or `--accent`)
in the shared token package, which reaches every surface including the editorial
register — its own change, and a design call. Flag for the next design-system
pass.

---

## Local dev correctness

- **L1 — `npm run dev:stack` produced a dashboard where every browser write was
  CORS-blocked.** — ✅ **Fixed (this branch).** Found while doing the browser
  pass for R1/R2.

  `parseAllowedOrigins` (`apps/vox-pop-api/src/app.ts:62`) falls back to
  `['http://localhost:9002']` when `ALLOWED_ORIGINS` is unset — a stale port
  from the pre-split Firebase Studio setup; `apps/web` has run on `:3000` for a
  long time. `dev:stack` set `PORT`, `VOXPOP_USE_EMULATOR`,
  `VOXPOP_ANTIPHONY_STUB`, `GCLOUD_PROJECT` and `SYSTEM_AUTH_TOKEN` on the BFF,
  but never `ALLOWED_ORIGINS`. The preflight therefore came back `204` with
  every CORS header *except* `Access-Control-Allow-Origin`, and the browser
  dropped the request:

  ```
  $ curl -i -X OPTIONS localhost:8091/api/v1/replies/<id>/status \
      -H 'Origin: http://localhost:3000' -H 'Access-Control-Request-Method: PATCH'
  HTTP/1.1 204 No Content
  access-control-allow-credentials: true
  access-control-allow-methods: GET,POST,PUT,PATCH,DELETE,OPTIONS
  ...                       # no access-control-allow-origin
  ```

  **Why it hid for so long:** reads are SSR'd through `serverProxy` (server-side,
  no CORS), so the dashboard *looks* fully working. Only browser-initiated
  writes fail — archive, delete, mark-read, reply notes, contact tags — and
  several of those fail quietly. Anyone verifying a write locally would conclude
  their own code was broken; that is exactly what happened here.

  *Fix:* `dev:stack` now passes
  `ALLOWED_ORIGINS=http://localhost:3000,http://localhost:3002`.
  *Follow-up (not done — wider blast radius):* the `:9002` fallback is still
  wrong, and its docstring still claims it exists "so first-run dev works". It's
  duplicated in `apps/telephony/src/app.ts:46` and pinned by tests in both apps,
  so correcting the default is its own change. Flag for the BFF audit.

- **L2 — `dev-login` can't exercise any client-side write locally.** — ✅
  **Resolved by the auth rewrite (found 2026-11-06).** The browser no longer
  has a Firebase SDK to sign in. `SessionTokenAuthAdapter`
  (`packages/web-auth/lib/auth/session-token-adapter.ts`) reads the same
  readable `__session` cookie that `dev-login` mints, so `authenticatedApi`
  has a bearer locally. The mechanism below no longer exists. This was checked
  in the code, not re-driven in a browser.
  Was: The
  documented local auth path (`POST /api/auth/dev-login`, per the `run-web`
  skill) mints the `__session` cookie — which is all `serverProxy` needs, so
  every SSR read works and the dashboard looks fully functional. But it never
  signs the **browser** Firebase SDK in, so `authenticatedApi` has no ID token
  and `getTokenOrThrow` throws `ApiError: Not authenticated` *before any request
  is made*:

  ```
  [useReplyRead] failed to mark reply read: ApiError: Not authenticated
      at getTokenOrThrow (packages/bff-client/authenticated-client.ts:41)
  ```

  So archive, delete, mark-read, notes and tags cannot be verified end-to-end
  locally — only their optimistic and rollback paths. This is the same root
  cause as June's **A9** ("Dev Login … never consumes the returned
  `customToken`"): the route *does* return one, nothing consumes it. Fixing A9
  would also make the local stack able to verify writes, which is a much better
  argument for it than the original one. Until then, the `run-web` skill's
  verification list should say it covers reads only.

---

## Spec drift & dead code

- **`specs/design-system.md` §7 no longer describes the code.** It documents
  `PanelControls` as "search input always on the left with `flex-1`, per-panel
  affordance on the right". Search moved into `PanelHeader`
  (`PanelHeader.tsx:47`, right-aligned, `w-44 sm:w-56`) and `ListControls`
  became a `justify-end` row of selects only (`ListControls.tsx:52`). The
  current shape is arguably better — the doc just needs to catch up. — ✅
  **Fixed (found 2026-11-06).** §7 now describes the one-bar `PanelHeader`
  composition, and `ListControls` / `PanelControls` are gone from the tree.
- **`specs/design-system.md` §4 documents `DashboardControls`**, which is not
  imported anywhere. Dead component, live spec section. — ✅ **Fixed
  2026-07-25.** `DashboardControls.tsx` + its test are deleted, and §4 now
  describes `ListControls`, the component that actually fills that slot (and
  records that search moved into `PanelHeader`, so §4 no longer contradicts §7).
  `DASHBOARD_CONFIG.FILTERS` / `FilterType` went with it — the deleted component
  was their only reader.
- **`BulkActionBar.tsx` (88 lines) is never imported**, and the multi-select
  props it needs (`isMultiSelectMode`, `isChecked`, `onToggleCheck`) are
  declared on `ReplyListItem` but never passed by `ReplyFeedPanel`. A complete
  bulk-action feature — including the mark-read action missing per **R2** — is
  built and unreachable. — ✅ **Deleted 2026-07-25.** *Still open:* the
  `isMultiSelectMode` / `isChecked` / `onToggleCheck` props survive on
  `ReplyListItem` **and** on `ReplyList`, which threads them through from
  `PerformanceDetailPanel` — that path is live, so the props weren't removed
  with the bar. Nothing passes them today; either wire multi-select on the
  prompt thread or drop the props there too.
- **`CLAUDE.md` says the Expo app "was removed 2026-06"**, but `apps/mobile/`
  exists in-tree (re-added by #748, "Phase-0 greenfield scaffold") with a
  working inbox tab. Worth correcting — it's the first thing an agent reads.
- **`REPLY_SORT_OPTIONS`** (`config/dashboard-controls.ts`) is exported and
  unused; `ReplyFeedPanel.tsx:183-190` documents why the Sort control was
  removed. Fine to keep, but it should reference `docs/tech-debt.md #9` from the
  config too, or it'll get re-wired by someone reading only the config. — ✅
  **Fixed (found 2026-11-06):** the export is deleted, and nothing in
  `apps/web` names it.

---

## Test coverage

> **Closed 2026-09-21.** The inversion described below is gone: the web suite is
> now **71 files / 549 tests** (from 38 / 129), and the Replies path — the gap
> this section was written about — carries its own tests, including
> `ReplyListItem.test.tsx`, `ReplyListItemMenu.test.tsx`,
> `ReplyDetailPanel.test.tsx` and `ReplyFeedPanel.test.tsx`. The argument below
> is kept because it is the reason step 8 of the fix order existed.

As of July: all 38 web test files passed (129 tests), but coverage was inverted
relative to importance — **the default landing tab was the only one with no
tests at all**:

| Path | Tests (July 2026) |
|---|---|
| `RepliesTab`, `ReplyFeedPanel`, `ReplyListItem`, `ReplyDetailPanel`, `ReplyListItemMenu` | none |
| `use-reply-feed`, `use-reply-search`, `use-reply-status` | none |
| `PerformanceTab`, `PerformanceListPanel`, `PerformanceDetailPanel` | ✅ |
| `PeopleClient`, `PersonDetailPanel` | ✅ |
| `use-dashboard-data`, `use-url-synced-selection`, `use-authed-query` | ✅ |

R1 (cache-key mismatch) and R2 (missing mark-read) are exactly the class of bug
a single render test would have caught.

The gap cuts both ways: R4 was *withdrawn* for the same reason. With no test
pinning `HighlightedText`'s behaviour, a plausible-looking reading of the code
went unchallenged and became a "High" finding. Characterization tests would
have refuted it in seconds — which is the argument for writing them even where
nothing appears broken.

---

## Prior-audit status (June 2026 dashboard findings)

| ID | Finding | Status |
|---|---|---|
| D1 | Layout shift on load | **Partial** — two-pane geometry fixed; skeleton internals still mismatch (**C1**) |
| D2 | "3 replies · No replies yet · —" | **Fixed** (**C7**) — `metaLine` is a segment list |
| D3 | Performance/People panels lack loading skeletons | **Fixed** — `PeoplePageClient` has one; Performance is SSR-seeded |
| D4 | Avatar upload keyboard-inaccessible | **Fixed** 2026-09-13 (**M1**) |
| D5 | Sentiment bars hardcode palette colors | **Fixed** (**C6**) — now `bg-success`/`bg-warning`/`bg-destructive` |
| D6 | Prompt detail is a dead end | **Fixed** — the prompt detail panel lists the prompt's replies (the panel is `PromptDetailPanel` since the Performance→Prompts rename) |
| D7 | Selection contrast | **Fixed** — selection is `bg-accent/15`, not the raw token; `text-muted-foreground` goes 2.16:1 → 4.22:1, and the 2px `border-l-primary` rail carries the signal. The measurements are preserved in `DashboardListRow.tsx`'s header comment and pinned by two tests |
| D8 | Sentiment bar is 4px and color-only | **Fixed** 2026-11-07 — prompt rows show an inline legend beside the bar (a Smile/Meh/Frown icon and count per sentiment, zeros omitted), the segments are gapped, and the row keeps its one accessible label |
| D9 | A11y duplications/gaps | **Fixed** — `NotesField` heading removed (**C4**); selected rows carry `aria-current` (**C10**, 2026-09-21) |
| — | People search misses `displayName` | **Fixed** (**C9**) — searches the rendered label |
| — | Back-button breakpoint drift | **Fixed** (**C2**) |
| A4 | Notification modal nags | **Fixed** 2026-09-14 (**M2**) — dismissal persists |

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
2. ~~**Close the write loops:** R1 (invalidate the keys the inbox actually uses)
   and R2 (call `/read`, reset the badge)~~ — **done.** S7 is now worth adding.
   These two were the difference between the inbox feeling alive and feeling
   broken.
3. ~~**Don't lose user work:** R3 (playback failure); R6 (delete confirm/undo) —
   resolved by removing a delete that never worked; C5 (notes save failure +
   debounce loss).~~ — **done.**
4. ~~**Mobile correctness:** S2 (safe-area), R5 (touch-visible action menu),
   S5 (z-index).~~ — **done.**
5. ~~**State/URL coherence:** R7, R8, S4 — treat as one change; they're the
   same underlying decision about whether tabs are real navigation.~~ —
   **done.** Tabs are real navigation: they push, they're anchors, and the
   search query rides the URL.
6. ~~**A11y + polish batch:** M1, C10, R12, C1, C11.~~ — **done.** M1
   (2026-09-13); C10, R12, C1 and C11 (2026-09-21). C1 and C11 were one fix:
   they were the same skeleton-vs-panel drift in two places, and both now
   derive their geometry from `PanelHeader` and `WorkspaceLayout` instead of
   restating it.
7. **Housekeeping:** ~~delete `BulkActionBar` + `DashboardControls` or wire them
   up~~ — **deleted;** ~~refresh `specs/design-system.md` §4~~ — **done;**
   ~~the `apps/mobile` note in `CLAUDE.md`~~ — **done** (CLAUDE.md rewritten
   2026-09-21). §7 (the `PanelControls` → `PanelHeader` + `ListControls` drift)
   remains.
8. ~~**Backfill tests on the Replies path** — ideally alongside step 2, so R1/R2
   land with regression cover.~~ — **done.** The suite went 38 files/129 tests
   → 71/549, and every Replies component named in § Test coverage now has a
   test file.

**Remaining as of 2026-11-07:** nothing. Items 1–7 of the 2026-11-06 list
(R11's fallback, R15, S3, C3's scroll half with C12's successor, C8, S7 then
S6, D8) are done, and M3 is closed by hiding the switcher until org scoping
ships; see each finding.
