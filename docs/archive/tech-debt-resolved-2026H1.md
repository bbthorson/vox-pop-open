---
status: archive
archived: 2026-07-20
last_appended: 2026-08-06
---

# Tech Debt — Resolved Items (through 2026-08)

Resolved entries moved out of [`docs/tech-debt.md`](../tech-debt.md) in two
passes — **2026-07-20**, when that registry was cut from ~1,650 lines to a
live-items-only list, and **2026-08-05**, when eight more sections came across
(see [§ Moved out 2026-08-05](#-moved-out-2026-08-05)). **Nothing here is open.**
This file exists so the diagnosis narratives stay findable — several were
expensive to produce, and a few record *why the obvious fix was wrong*, which is
worth more than the fix itself.

The live registry is still the single source of truth for what's left.

## Item index

Code comments across the repo cite these by number. Where they landed:

| Item | What it was | Resolved |
|------|-------------|----------|
| **#1** | Share button misaligned on the public prompt page | 2026-07-16 |
| **#3** | Recording indicator when capturing (`CaptureSweep`) | 2026-07-16 |
| **#4a** | AT Protocol opt-in removed from prompt creation | 2026-07-16 |
| **#5** | Rate-limit bucket collision → spurious "Too many requests" | 2026-07-16 |
| **#6** | Replies not listed under a prompt | 2026-07-17 |
| **#7** | "Embeds unfinished" — every claim already fixed when re-checked | 2026-07-16 |
| **#8** | Reply AI scoring pipeline — pull-first consumer + sweep + ops | 2026-07-21 |
| **#9** | Replies tab's filters silently dead (F7 H regression) | 2026-07-17 |
| **#10** | No local end-to-end path (Antiphony not wired into `dev:stack`) | 2026-07-17 |
| **#11** | `ReplyInteractiveFeed` deleted (unreachable surface) | 2026-07-17 |
| **#12** | Reply search matches nothing → honest disabled state | 2026-07-18 |
| **#12b** | Reply search re-enabled once transcripts landed | 2026-07-20 |
| **#13** | AT Protocol 3c accuracy pass (doc-only) | 2026-07-17 |
| **#14** | Stale `apps/mobile` deferred-migration entries (doc-only) | 2026-07-17 |
| **#15** | `dev:stack` doesn't start `apps/public` (:3002) | 2026-07-17 |
| **#4b** | New-prompt creation redesign (dot recorder + distribute) | 2026-07-26 |
| **#8b** | Enhancement rewiring — video (app-tier) + waveform (deleted) | 2026-07-21 |
| **Drift #2** | IVR/telephony extracted to `apps/telephony/` | 2026-06-22 |
| **Drift #4** | Response-envelope standardization on `apps/web` routes | 2026-06-22 |
| **Drift #5** | core-api deploying the mirror's root `apphosting.yaml` | 2026-06-22 |
| **Drift #6** | `packages/shared` CJS/ESM zod dual-package crash | 2026-06-23 |
| **Drift #3** | Workspace packages consumed via stale built `dist/` | 2026-07-21 |
| **Drift #1** | Direct Firebase imports in `functions/` outside the adapter layer | 2026-08-31 (obsolete — `functions/` deleted) |

**Nothing numbered is still open.** Drift #1 was the last one, and it closed
2026-08-31 as *obsolete* rather than done — see § Drift #1 below. *(This line has
been stale twice: until 2026-08-05 it still listed #8, #8b, and #4b, all closed
between 2026-07-21 and 2026-07-26; and from 2026-08-16 to 2026-08-31 it listed
Drift #1, whose subject had already been deleted.)*

## The pattern these keep demonstrating

#9, #12, and the telephony base-URL gap are all the same failure: **correct code
receiving absent data or config, failing silently.** Not logic bugs; no unit
test would have caught any of them. Worth reading the #9 and #12 entries
together if you're new to this codebase — that shape is its characteristic bug,
not code quality.

---

### ✅ Landed 2026-07-18

- **#12 — Reply search disabled with an honest reason.** Product call taken;
  `PanelSearchInput` grew `disabled`/`disabledReason`, `ReplyFeedPanel` gates it
  on `SEARCH_DISABLED_PENDING_TRANSCRIPTS`. Search wiring left intact — flipping
  the flag re-enables it. Full detail on the [#12 entry](#open--significant-found-2026-07-17).
  **Re-enabled 2026-07-20 — see #12b below.**

### ✅ Landed 2026-07-20

- **#12b — Reply search re-enabled.** The #8 enrichment pipeline now produces
  transcripts, so `/replies/search` has a real corpus. The whole change was
  flipping `SEARCH_DISABLED_PENDING_TRANSCRIPTS` to `false`; the search wiring
  (`useReplySearch`, the `isSearchMode` branches, the BFF `/replies/search`
  route) had been deliberately left intact for exactly this. With the flag gone,
  the `disabled`/`disabledReason` plumbing that #12 added to `PanelSearchInput`
  had no remaining caller and was removed, along with `SEARCH_DISABLED_REASON`
  and the disabled-state assertions in `PanelSearchInput.test.tsx`. Low-urgency:
  with only a handful of transcribed replies it won't feel like a feature yet,
  but it's correct to enable.

- **Drift #3 (partial) — stale `dist/` can no longer produce phantom type
  errors.** Root `build:packages`, hooked as `pretypecheck` + `predev:stack`;
  `packages/hosted/dist/` added to `.gitignore`. Reproduced the phantom TS2305
  and confirmed the hook prevents it. **Does not** cover editing a package while
  `dev:stack` runs — see the [Drift #3 entry](#architecture-drift-3--workspace-packages-via-stale-built-dist--resolved-2026-07-21).

- **#9 follow-ups closed (no code).** Step 6's stale route description was
  already fixed in the landing pass, and the `PersonDetailPanel` deep-link was
  verified correct — `promptId` comes from the same `postIdFromUri(root.uri)`
  derivation the server filter uses.

### ✅ Landed 2026-07-17

- **#9 — Replies tab's filters silently dead.** The BFF `/replies/feed` route now
  accepts `promptId`/`status`(default `live`)/`readStatus`/`dateFrom`/`dateTo` and
  applies them in-process after composition. The exact filter body was **extracted
  to a shared `matchesReplyFilters(view, filters)`** (`replies.ts`) called by both
  the feed and `/replies/search`, so the two can't drift again — search keeps its
  own transcript (`q`) check on top. `promptId` matches the reply's **thread root**
  (`record.reply.root`), not its direct parent. Filtering shrinks a page, so the
  feed **back-fills**: it pulls up to `MAX_FEED_UPSTREAM_PAGES` (5) upstream pages
  until it has `limit` matches, returns the **last examined** id as the cursor, and
  reports `nextCursor: null` **iff** the inbox is truly exhausted (cap-tripped ⇒
  non-null, so the client scrolls on). The SSR seed (`server-proxy-http.getFeed`)
  now **forwards the same filters** the client hook sends, so a deep-linked
  `?status=archived` seeds the right cache key instead of flashing the live inbox.
  Regression coverage in `replies.test.ts` (archived-not-in-live written first,
  each filter, page-boundary back-fill, cap→non-null cursor, empty-string date ≠
  400) + `server-proxy-http.test.ts`.

  **Step 0 decision — the Sort control was removed, not fixed.** Antiphony's
  `GET /posts` has no `order` param, and forward cursor pagination over a
  newest-first feed can't yield oldest-first without draining the whole inbox — so
  oldest-first is **not implementable at the BFF**. The dead toggle was removed
  from `ReplyFeedPanel` (the `order` types/`REPLY_SORT_OPTIONS` stay dormant for
  when Antiphony supports ordering). **Follow-up for `bbthorson/antiphony`:** add
  an `order`/`sort` param to `GET /posts` to restore it.

  **Verification caveat (same as #10):** covered by unit tests + typecheck/lint;
  not driven through a live boot (no JDK 21 on this machine). Now that #10's stub
  exists, the next person with an emulator can drive the Replies tab end-to-end.
  Bonus: the dead deep-link `/?tab=replies&promptId=…` (`PersonDetailPanel`) now
  lands on a correctly prompt-scoped inbox, since the feed + seed both honor
  `promptId`.

- **#11 — `ReplyInteractiveFeed` deleted.** ~215 lines (prompt header + reply
  list + playback + `ReplyDetailPanel`) plus its test, imported by nothing else —
  a superseded prompt-detail surface from before the WorkspaceLayout panels. Its
  own test kept it green, so nothing flagged it, and it read as a live worked
  example of "list a prompt's replies with playback" while being unreachable.
  Read before deleting: #6's inline playback covers the same ground, and better
  (its `togglePlay` had the same stuck-Pause bug Gemini caught on #737, plus no
  `onerror` and no stale-row guard). The two archived specs that name the file
  (`specs/archive/ai-enrichment-split.md`, `specs/archive/signed-url-migration.md`)
  are historical records and were left alone.

- **#6 — Replies not listed under a prompt.** `PerformanceTab` now passes its
  selected prompt into `useDashboardData`, and `PerformanceDetailPanel` renders
  the returned replies through the existing `ReplyList` (loading skeletons,
  empty state, inline playback on one reused `Audio` element).

  **The triage premise was wrong: "there is no endpoint for this" was false in
  three layers.** Antiphony has always had `GET /api/v1/posts/{postId}/replies`;
  the BFF has fronted it at `GET /api/v1/prompts/{postId}/replies` since Stream 4
  F2 (`prompts.ts:472` — composed, owner-tier gated, cursor-paginated); and
  `serverProxy.replies.getRepliesForPrompt` (`server-proxy-http.ts:388`) has
  wrapped that with tests. So the recommended fix — lifting `search`'s `promptId`
  predicate onto the feed — would have built a second, worse way to ask a
  question the stack already answered. **Do not do it for #6.** (It is still
  roughly right for **#9**, which is a different problem.) The note's evidence
  was the BFF feed route's own description saying filters are "client-side for
  now" — that string is stale and led the triage astray; #9 covers it.

  Only the UI was missing. The one wrinkle: `useDashboardData`'s replies query
  was **dead code** until now — `PerformanceTab` was its only caller and passed
  `{}`, so `activePromptId` was never set, and `use-dashboard-data.test.ts` mocks
  `useQuery` wholesale (asserting the query key, never running the queryFn). This
  change is the first time that fetch executes. It was **not verified live** —
  see the local-dev drift section: no local stack can serve `/prompts/*`. Risk is
  bounded because it reuses `adaptReplyPage` against the same
  `{items, nextCursor}` `ComposedReplyView` shape the Replies tab proves in prod.

  Design note: the list shows the prompt's **direct** replies (Antiphony's thread
  read is `reply.parent`-scoped) while the `Replies` metric above it counts the
  **whole thread** (`reply-creation.ts:138` increments on the thread *root*), so
  a reply-to-a-reply lands in the metric but not the list. The section header is
  therefore deliberately **not** captioned with a count — two numbers that
  disagree is worse than one. Revisit if threads get deep enough to notice.

### ✅ Landed 2026-07-16

- **#5 — "Too many requests" when creating a prompt.** Every rate-limit preset
  shared one `ratelimit_<ip>` Firestore bucket, so a client's 60/min `read`
  checks incremented the same counter `write` (10 per 15 min) then tested
  against — browsing the dashboard exhausted the write allowance and prompt
  creation 429'd. Keys are now `ratelimit_<bucket>_<ip>` via `bucketFor()`,
  which **must stay identical** in `apps/vox-pop-api/src/middleware/rate-limit.ts`
  and `packages/bff-client/rate-limit.ts` (both write the same collection).
  Regression tests: `packages/bff-client/rate-limit.test.ts`.
- **#1 — Share button misaligned on the public prompt page.** The header centers
  on a 72rem `max-w-editorial` column while the share button pinned to
  `right-4` (the viewport), so it drifted outside that column on wide screens.
  It now shares the header's column box and lands under the sign-in button.
  Dot sizing is viewport-derived (`dvh`/`dvmin`) and is unaffected.
- **#4a — AT Protocol opt-in removed from prompt creation.** The checkbox fed a
  publish route already deleted in F7 A2 pt.2; opting in only produced a
  "coming soon" toast. Removed the whole dead state slice (`publishToAtproto`,
  `SET_PUBLISH_TO_ATPROTO`, setter, submit branch), not just the input. Note
  this does **not** touch the AT Protocol follow-up (3c) below — that section
  described `/api/v1/atproto/publish-prompt` and `packages/core`, both of which
  are gone. (Its accuracy pass has since been done — punch-list #13, 2026-07-17.)
- **#3 — Recording indicator when capturing.** New `CaptureSweep`
  (`packages/embed-ui/src/components/CaptureSweep.tsx`) + the `captureSweep`
  preset in `motion.ts`, wired into **both** recorders (`ReplyDot`,
  `RecordingContent`), so apps/public and apps/embed are covered by the one
  change.

  **The triage premise was wrong** and the fix is narrower than it read: the
  dots were *not* signal-less — a `HairlineRipple` already rendered during
  recording in both. But the ripple is **amplitude-reactive**, so it dies to
  nothing in a silent room — exactly when the user most needs to know the take
  is still rolling. `CaptureSweep` is level-independent and holds through
  silence; it complements the ripple rather than replacing it.

  Design note: `ListenDot`'s playback sweep is **determinate** (`currentTime /
  duration` fills a conic wedge). Capture has no known duration, so the wedge
  **rotates at a constant rate** instead of filling — same circular vocabulary,
  honest about the indeterminacy. Gated on the recorder's `isRecording`, *not*
  `phase === 'recording'`: the phase flips optimistically on tap while
  `getUserMedia` is still resolving, and a sweep in that gap would claim a hot
  mic before there is one. `aria-hidden` — it's a redundant cue; the centered
  control already swaps to a "Stop recording" button, which is what screen
  readers announce. Under `prefers-reduced-motion` it holds a **static tint**
  rather than dropping out, so reduced-motion users don't get the *least*
  signal.

  Verified live on `/prompts/new` (sweep in the DOM, gated correctly, rotating)
  and visually at full dot size. **Known limitation:** on `/prompts/new` the
  `DotMark` is only 80px — exactly the size of the opaque 80px record button
  covering it — so the sweep is occluded there and adds nothing visible until
  **#4b** resizes that dot. It is fully visible on the large reply dots, which
  is what #3 was about.


---

### Open — small, ready to pick up

Populated 2026-07-17 by promoting genuinely small tasks out of the registry
below — all three (#13, #14, #15) were then done in the same pass.

- ~~**#13 — AT Protocol follow-up (3c) accuracy pass (doc-only).**~~ ✅ **Done
  2026-07-17.** The [AT Protocol follow-up (3c)](../tech-debt.md#at-protocol-profile--dropped-publish-out-optional-import-in--doc-only)
  section was re-derived against the BFF + Antiphony topology: the removed
  `/api/v1/atproto/publish-prompt` route, deleted `packages/core` transformer, and
  retired core-api-as-canonical-store are now described as gone, the surviving
  surface is scoped to login/identity, and the remaining 3c work is reframed as a
  from-scratch build with the DPoP-session-portability question called out.

- ~~**#14 — Stale `apps/mobile` "Deferred Migrations" entries (doc-only).**~~
  ✅ **Done 2026-07-17.** `apps/mobile` was removed 2026-06; the two entries that
  pointed at `apps/mobile/src/services/people.ts` and `apps/mobile/app/login.tsx`
  were consolidated into a single "superseded by the rebuild" pointer
  (`specs/future/mobile-app.md`), and the resolved apps/web foreground-FCM note
  that was riding along was split out into its own entry.

- ~~**#15 — `dev:stack` doesn't start `apps/public` (:3002) (small code).**~~
  ✅ **Done 2026-07-17.** The `concurrently` block in `package.json` (`dev:stack`)
  now runs a third `public` process (`-n bff,web,public` +
  `npm run dev -w @vox-pop/public`). No inline env needed — `apps/public`'s
  committed `.env.development` already sets the server-side
  `VOXPOP_API_BASE_URL=http://localhost:8091`, which `next dev` loads
  automatically. Removes the "run it by hand" caveat that kept biting punch-list
  verification.


---

### Open — significant, found 2026-07-17

- **#9 — The Replies tab's filters are silently dead (regression from F7 H,
  #732).** ✅ **RESOLVED 2026-07-17 — see the [Landed](#-landed-2026-07-17) note
  above for what shipped.** The diagnosis + plan below is kept as the record of
  how it was fixed (the plan was executed as written, including the Step 0
  decision to remove the Sort control). _(Numbered **#8** in PR #737's body/commits — that collided with the
  pre-existing #8 below, so it is **#9** from here on. Same item.)_ `use-reply-feed.ts:52` builds
  `?promptId=&status=&readStatus=&order=&dateFrom=&dateTo=` and sends it to the
  BFF's `/replies/feed`, whose query schema (`replies.ts:174`) declares only
  `{limit, cursor}`. Zod **strips** unknown keys rather than rejecting them, so
  the server drops every filter and returns the unfiltered inbox — no 400, no
  log, no visible failure. Nothing filters client-side either: there is no
  `.filter(` over `feedReplies` in `use-reply-feed`, `RepliesTab`, or
  `ReplyFeedPanel` — the hook only flattens pages (`use-reply-feed.ts:116`).

  **It is a regression, not an original gap.** core-api's feed
  (`apps/core-api/src/adapters/inbound/rest/replies-feed.ts` at `a65d876d^`)
  declared and enforced `promptId`, `authorUid`, `status`, `readStatus`, `order`,
  `dateFrom`, `dateTo` server-side. F7 H repointed the browser at a BFF route
  that never reimplemented them. The BFF route's description still claims the
  filters are "client-side for now" — **that string is false** and is what sent
  #6's triage down the wrong path.

  User-visible today: the prompt-scope chip does nothing; `status` defaults to
  `'live'` and is ignored, so **archived replies show in the inbox**; the
  newest/oldest sort from #659 is dead; date bounds are ignored. The tell:
  `/replies/search` *does* honor all of these server-side, so the filter bar
  works while you're typing a search and stops the moment you clear the box.
  The dead deep-link at `PersonDetailPanel.tsx:392`
  (`/?tab=replies&promptId=…`) lands on the unfiltered inbox for the same reason
  — which is why **#6 deliberately did not add a jump-to-Replies-tab link**.

  **Why it isn't a one-line schema fix.** Antiphony's `GET /posts` accepts only
  `kind`/`rootAuthor`/`limit`/`cursor` (verified against the live spec at
  `https://api.antiphony.dev/openapi.json`, 2026-07-17), so the BFF cannot push
  any of these upstream. `status`/`readStatus`/notes/sentiment are app-layer
  Firestore enrichment the BFF owns — they only exist *after* composition, so
  filtering necessarily happens in-process, after the upstream read.

  ---

  #### Plan (drafted 2026-07-17 — ready to execute)

  **Step 0 — split `order` off; it is a different problem.** Antiphony has **no
  `order` param**, and forward cursor pagination over a newest-first feed cannot
  yield oldest-first without draining the entire set. So the #659 sort is **not
  fixable at the BFF**. Either drop the control from `ReplyFeedPanel` until
  Antiphony supports it, or open an issue on `bbthorson/antiphony`. **Do not**
  try to emulate it in-process. Decide this first — it changes the UI diff.

  **Step 1 — accept the five implementable filters** (`promptId`, `status`,
  `readStatus`, `dateFrom`, `dateTo`) on `feedRoute`'s query schema
  (`replies.ts:174`). Mirror `SearchQuerySchema` exactly: same names, same
  defaults (`status` → `'live'`, `readStatus` → `'all'`), and **the same lenient
  `!v` date refinement** — a cleared date picker sends an empty string, and a
  strict check would turn "I removed my filter" into a 400 (the search schema
  already documents this trap).

  **Step 2 — lift search's predicate; do not duplicate it.** The search handler
  already contains the exact filter body, including the correct
  **thread-root** `promptId` check. Extract it to a shared
  `matchesReplyFilters(view, filters)` in the same file and call it from both
  routes, so the two can't drift. **Leave the `q`/`needle` transcript match
  out of the shared predicate** — text search is search-only; the feed has no
  `q`. Search calls the shared predicate *and then* its own text check.

  > **Correction to an earlier note in this doc:** `GET /prompts/:id/replies` is
  > **not** a drop-in for the feed's `promptId`. That endpoint is
  > `reply.parent`-scoped (direct replies), while the feed/search filter means
  > the thread **root** — a reply-to-a-reply belongs to the prompt that started
  > the thread. Using the thread endpoint here would silently drop nested
  > replies. Filter on `r.record.reply?.root?.uri`, as search does.

  **Step 3 — pagination is the real work.** Filtering *after* the upstream page
  means 20 fetched can become 2 matched, or 0 while `nextCursor` is non-null.
  Fill server-side: loop upstream pages until `limit` matches are collected or
  upstream is exhausted, **capped** (~5 upstream pages / 100 posts per request)
  so latency stays bounded. Return the cursor of the last **consumed** upstream
  post — not the last matched one — or the next page re-scans what this one
  already rejected. **Cursor rule:** return `null` if and only if upstream is
  exhausted (its `nextCursor` came back `null`) — that is the one signal that
  ends the client's infinite scroll. If the **cap** trips with a partial page,
  upstream is *not* exhausted, so return a non-null cursor and let the client
  scroll for the rest. Getting these two cases backwards either truncates the
  feed silently or spins forever on a feed that has ended. This is strictly
  better than search's
  one-shot `SEARCH_SCAN_LIMIT = 100` (which genuinely under-lists): the cursor
  keeps advancing, so the set stays **complete**, just unevenly paged.

  **Step 4 — client.** `use-reply-feed.ts:52` already sends every param, so there
  may be **no client change** beyond step 0's `order` decision. Verify
  `replyFeedFilterKey` still matches the server seed in `dashboard/page.tsx` —
  `RepliesTab` carries a comment warning that client/server filter-key drift
  causes an unwanted refetch on mount.

  **Step 5 — tests.** `replies.test.ts` has **no feed-filter coverage at all** —
  that absence is how this shipped. Cover: each filter honored; the fill loop
  crossing an upstream page boundary; the cap returning a non-null cursor; an
  empty-string date not 400ing. Write the archived-in-inbox case first, as a
  failing test.

  **Step 6 — fix the string that caused this.** The feed route's description
  still claims app-layer filters are "client-side for now". It is false, and it
  is what mis-triaged #6. Replace it with what's honored and what isn't.

  **Then:** re-check the dead deep-link at `PersonDetailPanel.tsx:392`, and
  reconsider the jump-to-Replies-tab link #6 deliberately omitted — both become
  correct once the feed honors `promptId`.

  > **✅ Both follow-ups closed 2026-07-18 (verified, no code needed).**
  >
  > - **Step 6 was already done** in the landing pass — `replies.ts:180-186`
  >   documents each filter honestly; the "client-side for now" string is gone.
  > - **The deep-link is correct, and by construction.** The worry worth checking
  >   was the opposite of a dead link: `PersonDetailPanel.tsx:392` builds
  >   `?promptId=${reply.record.promptId}`, and if that were `undefined`
  >   post-Antiphony, #9 making the filter live would have turned a
  >   *harmlessly-ignored* param into a filter on the literal string
  >   `"undefined"` — i.e. an **empty inbox**, a fresh regression caused by the
  >   fix. It isn't: `antiphony-view-adapter.ts:168` fills `promptId` from
  >   `record.reply.root.uri` via `postIdFromUri`, which is the *same derivation*
  >   `matchesReplyFilters` uses on the server. Link and filter agree because
  >   they share the helper, not by coincidence.
  >
  > Worth noting for whoever revisits: the panel reads `/replies/feed?limit=100`
  > and narrows by author client-side, so `record.promptId` arriving via
  > `adaptReplyPage` is load-bearing for both the deep-link *and* the
  > prompt-title lookup at `:105`. If that adapter field is ever dropped, both
  > break silently and together.

  **Verification reality:** #10 means this cannot be driven locally. It is
  BFF-side with pure predicate logic, so route tests are a genuine substitute —
  unlike #6, which was UI. Do not let that argue for skipping #10.

- **#12 — Reply search matches nothing (and looks like it works).** ✅
  **RESOLVED 2026-07-18 — honest disabled state.** The product call (product
  owner, 2026-07-18) was **option 2 of the three below: an honest disabled
  state**, not hiding the box and not shipping it dead. `PanelSearchInput` gained
  `disabled` + `disabledReason`; `ReplyFeedPanel` passes them behind a single
  named flag, `SEARCH_DISABLED_PENDING_TRANSCRIPTS`. The reason
  (*"Search needs transcripts — coming soon"*) **replaces** the placeholder and
  the `aria-label` and is set as `title`, so it reaches sighted, screen-reader,
  and hover users alike — a disabled control whose reason is invisible is just a
  broken control.

  **The search wiring was deliberately left intact** — `useReplySearch`, the
  `isSearchMode` branches in `ReplyFeedPanel`, and the BFF `/replies/search`
  route are all untouched and still correct. Re-enabling is **flipping the flag
  to `false`**, nothing more. With the input disabled, `searchQuery` stays `''`,
  so `isSearchMode` is never true and no dead requests are issued.

  Coverage: `PanelSearchInput.test.tsx` (5 tests) asserts the field is genuinely
  inert (typing does not reach `onChange`) *and* that the reason reaches the
  accessible name — the attribute alone would pass while the user learned
  nothing. Diagnosis below kept as the record of why.

  Original writeup: Found
  2026-07-17, following the #8 thread to its end. `/replies/search` filters on
  `r.transcription`, and **as of F3 there is no transcript source at all**:
  Antiphony's `embed.transcript` is empty because the BFF never sends
  `processing: { transcribe: true }` **and Antiphony's transcription service has
  not launched yet** (product owner, 2026-07-17); the enrichment record's
  `transcription` fallback is filled by "the deferred producer", which is the
  no-op stub in #8. Both sources empty ⇒ `transcription` is `undefined` on every
  reply ⇒ **the predicate rejects everything, for every query.**

  Pre-F3 replies don't rescue it: the feed reads Antiphony now, so legacy
  Firestore `replies/{id}` docs aren't in the corpus at all.

  **Why it's separate from #8 and not just a symptom:** it's a *user-facing
  surface that is silently dead today*, and it stays dead for the whole window
  between now and Antiphony's transcription launch + our opt-in + (maybe) a
  backfill. The search box renders, accepts input, spins, and returns "No
  matches" — indistinguishable from "you have no replies about that". #8 is
  blocked on decisions; this needs a **product call now**: hide the search box
  until transcripts exist, show an honest "search needs transcripts, coming
  soon" state, or ship it knowing it always returns nothing.

  No test would catch this and none is missing — the route's predicate is
  *correct*. Its input is absent. That's exactly the failure mode #9 has
  (right code, wrong/absent data), which is worth noting as a pattern: this
  codebase's live bugs are not in its logic.

- **#10 — Nothing on the punch list can be verified live (Antiphony isn't wired
  into `dev:stack`).** ✅ **RESOLVED 2026-07-17 — stub at the BFF boundary.**
  A local-dev in-memory fake for Antiphony (`apps/vox-pop-api/src/lib/antiphony-stub.ts`)
  now serves the read/write surface the BFF calls (`GET/POST /posts`,
  `GET /posts/{id}`, `GET /posts/{id}/replies`, `POST /audio/upload`) from a
  fixture keyed to the same ids/uids as `seed-dev-data.mjs`, so Firestore
  composition (replier identity, transcript enrichment) lines up. It hooks into
  the one funnel `fetchUpstream` and is gated **entirely** by
  `VOXPOP_ANTIPHONY_STUB` (set by `dev:stack`) — inert in every deployed env.
  The RSC base (`apps/web/.env.development`) now points at the **local** BFF, and
  `apps/public` got its mandatory server-side `VOXPOP_API_BASE_URL`. So
  `dev:stack` now boots a dashboard that reads its own data. **Verification
  caveat:** covered by 10 route-level unit tests (`antiphony-stub.test.ts`) +
  typecheck; **not driven through a full live boot in the landing session
  (no JDK 21 on that machine → emulators wouldn't start)**. It's BFF-side
  predicate/fixture logic, so tests are a genuine substitute — but the first
  person with a working emulator should confirm the dashboard renders. Decommission
  the stub if/when local dev points at a real Antiphony instance.

  Original problem (kept for context): `ANTIPHONY_API_BASE_URL`
  / `ANTIPHONY_SERVICE_TOKEN` are set in **no `.env` in the repo**, so the local
  BFF's `antiphonyToken()` returns undefined and every `/api/v1/prompts/*` read
  503s "Antiphony client not configured". Post-E2 the canonical prompt/reply
  store **is** Antiphony, so the Firestore emulator seed cannot stand in. Add to
  that the RSC base pointing at the deployed BFF
  (`apps/web/.env.development:33`), which won't accept an emulator-minted
  session, and the result is that `npm run dev:stack` boots a dashboard that
  cannot read its own data.

  **This is not a papercut — it is why #3 shipped with a "known limitation" and
  #6 shipped unverified-live.** Every remaining item is UI over data the local
  stack can't serve, so each one either ships on tests alone or doesn't ship.

  **Needs a decision, not just a fix** (the same one flagged in the drift section
  below, now overdue): run Antiphony locally, stub it at the BFF boundary, or
  point dev at a shared/staging instance. Only the third is cheap today. Whatever
  is chosen, the fallout is already inventoried below — `dev:stack` doesn't start
  `apps/public` (:3002), `apps/public/.env.development` lacks the server-side
  `VOXPOP_API_BASE_URL`, `scripts/preflight.mjs:87` still probes the deleted
  core-api on :8090 and accepts a JDK that firebase-tools now rejects, and
  `docs/local-dev.md` + `.claude/skills/run-web/SKILL.md` document that dead
  topology. Do the decision first; the doc/config repairs are mechanical after it.

---

- ~~**#7 — Embeds unfinished.**~~ **Closed 2026-07-16 — every claim in it was
  already fixed when re-checked.** `apps/embed` **does** typecheck (the
  `App.tsx:123` TS2322 on `EmbedPrompt`'s props is gone — #734's embed
  consolidation fixed the prop shape), root `npm run typecheck` exits **0 with
  zero errors**, and the README documents `VITE_VOXPOP_API_BASE_URL` /
  `VITE_HOST_APP_BASE_URL` against the BFF with no `CORE_API_BASE_URL` or
  `core-api` dev command (#736's docs pass). The only surviving `core-api`
  mentions in the app are historical comments in `src/lib/config.ts` +
  `src/lib/api.ts` explaining what changed — not drift.

  Both fixes landed the *same day* this item was triaged (#734, #736), which is
  why it read as open. If "embeds unfinished" still means something, it's a
  product-completeness question that needs restating from scratch — the audit
  this entry asked for has no findings left to act on.

---

## Local dev stack drift (found 2026-07-16 verifying #3; widened 2026-07-17 verifying #6)

> **✅ Mostly resolved 2026-07-17 (alongside #10).** The config/doc items below
> are fixed: `scripts/preflight.mjs` now checks port **8091** (BFF, not the
> deleted core-api :8090) and **hard-fails on JDK < 21** (parses `java -version`
> instead of just checking `java` exists) with a core-api→BFF comment sweep;
> `docs/local-dev.md` documents **JDK 21+** and the correct `:3000` dev-login
> origin; `.claude/skills/run-web/SKILL.md` was rewritten to the BFF/:8091
> topology with an honest note that live tab-verification depends on the stack
> serving data; `apps/web/.env.development`'s RSC base now points at the **local**
> BFF; and `apps/public/.env.development` gained the mandatory server-side
> `VOXPOP_API_BASE_URL`. **Fully resolved 2026-07-17 (punch-list #15):**
> `dev:stack` now starts `apps/public` (:3002) as its own `public` process, so no
> item here remains open. Per-item strike-throughs below.

All of these were hit in one sitting trying to *see* a punch-list change run.
They're config/doc drift, not architecture — but they sit directly in the path
of verifying anything on the public capture surface, so they're recorded here
rather than lost.

> **2026-07-17 — it's broader than "the capture surface".** Trying to verify #6
> showed **no prompt or reply surface has a local end-to-end path**, the
> dashboard included. `ANTIPHONY_API_BASE_URL` / `ANTIPHONY_SERVICE_TOKEN` are
> set in **no `.env` in the repo**, so the local BFF's `antiphonyToken()` returns
> undefined and every `/api/v1/prompts/*` read 503s "Antiphony client not
> configured" — and post-E2 the canonical prompt/reply store is Antiphony, so the
> Firestore seed can't stand in. Combined with the RSC base pointing at the
> deployed BFF (below), which won't accept an emulator-minted session,
> `npm run dev:stack` boots a dashboard that cannot read its own data. **#6 was
> therefore merged unverified-live**, on tests plus the fact that its endpoint is
> proven in prod by the Replies tab. This is now the single biggest tax on the
> punch list: every remaining item is UI on data the local stack can't serve.
> The real decision (run Antiphony locally / stub it / point dev at a shared
> instance) is the one already flagged below — it is no longer deferrable.

- **✅ RESOLVED — The public prompt page can't run locally at all.** Both
  blockers cleared: (1) `apps/public/.env.development` now sets the server-side
  `VOXPOP_API_BASE_URL`, and (2) the local BFF serves `/api/v1/prompts/:id` via
  the #10 Antiphony stub instead of 503ing. (`dev:stack` now also *starts*
  `apps/public` on :3002 as its own `public` process — punch-list #15.) Original writeup: Two
  blockers, stacked. (1) `apps/public/.env.development` sets only
  `NEXT_PUBLIC_VOXPOP_API_BASE_URL`; the RSC read path needs the **server-side**
  `VOXPOP_API_BASE_URL`, which E2 made mandatory with no fallback, so
  `/[handle]/[promptId]` 500s on `bffBase()`. (2) Setting it to
  `http://localhost:8091` only gets you a **503** from the BFF on
  `/api/v1/prompts/:id` — "Antiphony client not configured". The canonical
  prompt store now lives in the separate Antiphony service, which `dev:stack`
  neither runs nor points at. So **reply capture — the #3/#4b surface — has no
  local end-to-end path today.** (1) is a one-line env fix; (2) is the real
  question: run Antiphony locally, stub it, or point dev at a shared instance?
  Also note `dev:stack` doesn't start `apps/public` (:3002) at all.
- **✅ RESOLVED — `apps/web`'s dev RSC reads point at *production*.** Now points
  at the local BFF (`http://localhost:8091`), with a comment explaining why the
  deployed BFF can't stand in (it 401s emulator sessions). Original writeup:
  `apps/web/.env.development:33` sets `VOXPOP_API_BASE_URL` to the deployed
  Cloud Run BFF (`https://vox-pop-api-…run.app`) while
  `NEXT_PUBLIC_VOXPOP_API_BASE_URL` (line 29) points at `localhost:8091`. So
  under `npm run dev:stack` the browser talks to the local BFF but server
  components read the deployed one — the local BFF the stack just booted serves
  only half the app. **Verify intent before changing**: if deliberate, say so in
  the file; if not, it means local RSC work has been silently reading prod data.
- **✅ RESOLVED — `npm run doctor` is stale and passes when it shouldn't.** Now
  probes **:8091** (the BFF), parses `java -version` and **hard-fails on JDK < 21**
  (no more green-doctor-into-hard-failure), and the core-api comments are swept to
  BFF. Original writeup:
  `scripts/preflight.mjs:87` still probes port **8090 for `core-api`** (deleted
  in E2; the BFF is 8091), and its Java check accepts **JDK 17** — which
  firebase-tools now rejects outright (`Error: firebase-tools no longer supports
  Java version before 21`). Preflight printed "✓ Java on PATH" and "Preflight
  passed", then the emulators died on the next line. A green doctor that boots
  into a hard failure is worse than no doctor. Its Node-25 message also still
  describes "core-api's dev server".
- **✅ RESOLVED — `docs/local-dev.md` documents the wrong JDK.** Now says **JDK
  21+** and recommends `openjdk@21`, and its dev-login example uses the correct
  `:3000` origin. `.claude/skills/run-web/SKILL.md` was rewritten to the BFF/:8091
  topology (JDK 21, no core-api :8090) with an explicit caveat that the tab
  verifications depend on the stack actually serving data. Original writeup:
  Lines 36 and 100–101 say **JDK 17+** and recommend `openjdk@17` — that JDK
  cannot boot the emulators anymore.

---

### 2. IVR / telephony extracted to `apps/telephony/` — ✅ resolved (2026-06-22)

**Was:** IVR code lived in `functions/src/ivr/*`; the tier-2 data-separation model called for it to become its own deployable.

**Done:** `functions/src/ivr/` is gone (zero `ivr`/`Twilio` references remain in `functions/`). `apps/telephony/` is now a full hexagonal Hono deployable carrying the telephony surface — `adapters/inbound/rest/` (`webhooks-sip`, `call-forwarding`, `phone-lookup`), `lib/` (`ivr-service`, `twilio` adapter, `sms`, `lookup`, `forwarding`, `core-api-client`, `carrier-codes`), and its own `middleware/`, `app.ts`, `apphosting.yaml`, tests. It's in the npm workspaces (`apps/*`).

**Remaining (ops, not drift):** `apps/telephony` exists in code but does **not** yet have its own deployed App Hosting backend — `apphosting:list` shows only `vox-pop`, `vox-pop-prompts`, `vox-pop-core-api`. Provisioning the live backend is a deferred operational step, tracked here so it isn't lost; it's not architecture drift.


---

### 4. Response-envelope standardization on `apps/web` routes — ✅ resolved (2026-06-22)

**Was:** the `{ success, data }` / `{ success: false, error }` envelope was enforced on core-api / telephony / relationships (via `vox-pop/no-success-envelope-extras`) but **not** on `apps/web`'s surviving same-origin auth + AT Protocol routes, which returned ad-hoc shapes (`{ status: 'success' }`, `{ url }`, `{ customToken }`, `{ token }`, `{ status: 'error', message }`). Each ad-hoc shape forces bespoke client unwrap and risks silent field-mismatch bugs (cf. #569).

**Done:**
- The product auth/atproto routes (`authorize`, `authorize-login`, `consume-token`, `publish-prompt`, `auth/session` + `ensureSessionCookie`) now build responses via `jsonData` / `jsonError` (`@vox-pop/bff-client/route-envelope`), and their callers unwrap the envelope (`api.postData`, `body.data.*`, `body.error.message`).
- A new **`vox-pop/require-success-envelope`** ESLint rule (complement to `no-success-envelope-extras`) flags any inline non-envelope `.json({ … })` in an `apps/web` route handler; both rules are wired into `apps/web/eslint.config.mjs` for `src/app/api/**/route.{ts,tsx}`. So new routes can't regress.
- **Allowlisted (not the product API):** the dev/test-only routes `auth/dev-login`, `auth/e2e-login`, `seed` (hard-gated to 404 in prod). **No allowlist needed** for external-spec routes like `atproto/client-metadata.json` — the rule only inspects inline object literals, so passing a pre-built variable is the escape hatch.

**Also fixed in the same change:** `atproto/publish-prompt` was found **404ing in production** — it's called via the cross-origin-capable `authenticatedApi` but was absent from the `SAME_ORIGIN_PATHS` carve-out, so it resolved to core-api (which has no such route). Added the apps/web-only atproto cluster to the carve-out.

---

### 5. core-api deploys the MIRROR's *root* `apphosting.yaml` — ✅ resolved (2026-06-22, #654); ⚠️ MOOT since 2026-06-27 (mirror sync retired)

> **Update 2026-06-27:** the `bbthorson/vox-pop-core` mirror + `sync-public-core.yml` are **retired** — the Antiphony open core now lives in the standalone `bbthorson/antiphony` repo. `vox-pop-core-api` is frozen legacy (no longer auto-redeploys) until the Stream 4 migration. The mechanism below no longer runs; kept for history. (The note about this repo's *own* root `apphosting.yaml` configuring the separate `vox-pop` **web** backend still holds.)

**Was:** the `vox-pop-core-api` App Hosting backend is rooted at `/` and deploys the **mirror's root `apphosting.yaml`**. The sync workflow only copied the `apps/core-api/` *subtree*, not the mirror root, which was hand-maintained and silently diverged — so `apps/core-api/apphosting.yaml` (the file CLAUDE.md says to edit) was effectively dead config.

**How it bit us (2026-06-12):** the A6 `ALLOWED_ORIGINS` change (PR #585) went to `apps/core-api/apphosting.yaml` and never took effect; the deployed (mirror-root) allowlist was missing the embed origins, CORS-blocking the embed. Fixed then by hand-editing the mirror root.

**Fix shipped:** `apps/core-api/apphosting.yaml` is now the **single source of truth**. It carries a top-level `rootDirectory: apps/core-api`, making it a complete deployable root config, and the sync workflow regenerates the mirror's root `apphosting.yaml` from it on every sync (`cp` + commit-if-drifted in `.github/workflows/sync-public-core.yml`). Editing `apps/core-api/apphosting.yaml` on private master now propagates to what production runs — no more hand-maintained mirror root. (Verified at cutover: the regenerated root is byte-identical in deployable content to the prior hand-maintained one, so the change was a no-op deploy.) NB the private repo's *own* root `apphosting.yaml` still configures the separate `vox-pop` **web** backend — distinct file, don't confuse them.

---

### 6. `packages/shared` was CJS while core-api is ESM → zod dual-package crash under `tsx` — ✅ resolved (2026-06-23)

**Was:** `apps/core-api` is `"type": "module"` (ESM) but `packages/shared` had no `type` field (→ CJS). Under the `tsx` dev runtime this split the single hoisted `zod` install into **two module instances**: core-api's ESM code (and `@hono/zod-openapi`, which calls `extendZodWithOpenApi`) loaded `zod/index.js` (ESM) and patched `.openapi()` onto that `ZodType` prototype, while `packages/shared`'s CJS source `require`d `zod/index.cjs` (CJS) — a different prototype with no `.openapi()`. So any core-api route calling `.openapi()` on a shared-defined schema (first hit: `ConnectorTypeSchema` in `connectors.ts`) crashed at module load with `TypeError: ConnectorTypeSchema.openapi is not a function`, taking down `npm run dev:stack`'s core-api.

**Why it was latent:** zod shipped CJS-only until **3.25**, which added dual ESM/CJS exports; the lockfile bump to `zod@3.25.76` is what surfaced the pre-existing type mismatch. Vitest was unaffected (Vite dedupes zod to one instance), so the full test suite passed while only `tsx` dev crashed — same class of ESM/CJS-interop issue noted in Drift #3.

**Fix shipped:** `packages/shared` is now `"type": "module"` so tsx/bundlers load its **source** as ESM, unifying the zod instance with core-api. For the **built** `dist/`, the package now emits a **dual ESM/CJS build via `tsup`** (`packages/shared/tsup.config.ts`): `dist/esm/*.js` for ESM `import` and `dist/cjs/*.cjs` for the one runtime consumer that `require()`s it (`functions/`, via `@antiphony/shared`). The explicit `.cjs` extension marks CommonJS, so the original `dist/package.json {"type":"commonjs"}` marker (`scripts/write-cjs-marker.mjs`) was **retired**. `zod` stays `external` so a single instance crosses the boundary. Verified: `functions` `require('@antiphony/shared')` resolves, typecheck/lint/tests stay green, and `@arethetypeswrong/cli` reports no problems across CJS/ESM consumers. (This also cleared the external-publish dual-package gate — see `specs/antiphony.md`.)

**Watch for:** `packages/core` is still CJS (no `type`). It doesn't currently trip this (core-api boots clean), but if a core-defined zod schema ever gets a `.openapi()` call in a core-api route, apply the same `type: module` + CJS-dist-marker treatment.


---

### AT Proto: blob CID migration — ✅ moot — `[doc-only]`

Was a `TODO(blob-cid-migration)` in `packages/core/services/atproto-lexicon.ts`
(now deleted with `packages/core`): `BlobRef.ref` could transiently hold a Firebase
Storage URL instead of a real CID during the `audioUrl → audio: BlobRef`
migration, and apps/web publisher code had to handle it. **Superseded** — audio
blobs are now owned by **Antiphony** (served via CDN), the `audioUrl → BlobRef`
migration was a core-api-era concern, and the apps/web publisher it referenced no
longer exists. Nothing to carry forward.

---

### Web foreground-FCM remount churn — ✅ resolved — `[doc-only]`

(Formerly filed under "Phone-OTP flow not shared with mobile", whose
`apps/mobile` target no longer exists — see the consolidated mobile entry above.)
The `NotificationManager` FCM remount churn (it re-probed support + re-subscribed
the foreground `onMessage` listener on every cross-group navigation) is resolved:
the listener setup now lives in a module-scoped, idempotent
`ensureForegroundMessageListener` (`apps/web/src/lib/firebase/foreground-messages.ts`),
so remounts are no-ops.

---

### CSP hardening on `apps/core-api` — ✅ resolved (2026-06-22, #656)

A strict API-tier security-headers middleware now runs globally on core-api
(`apps/core-api/src/middleware/security-headers.ts`, wired in `app.ts`): CSP
`default-src 'none'` + `frame-ancestors/base-uri/form-action 'none'`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a locked-down
`Permissions-Policy`, and `Cross-Origin-Resource-Policy: cross-origin` (kept
permissive on purpose — core-api is a cross-origin API; CORS still gates
credentialed reads). core-api serves only JSON, so this is far stricter than
apps/web's HTML CSP and was safe to apply without an allowlist.

---

### `/api/v1/system/*` surface — ✅ documented (2026-06-23, #657)

**Was:** the internal/system REST surface used by hosted-tier callers had no
spec, no contract, and no OpenAPI coverage — only per-file header comments. The
originally-planned `/api/internal/*` path (concept in the archived
`specs/archive/decoupling-migration.md`) was never built; the surface landed as
`/api/v1/system/*` (system-auth callbacks) instead, and its planned
`POST /api/internal/enrichments/:replyId` enrichment write-back never shipped —
that path still writes direct-to-Firestore (Architecture Drift #1, above).

**Done:** the 9-route surface (system-auth, off the public OpenAPI contract) is
catalogued in **`docs/system-api.md`** — auth mechanism, per-endpoint
request/response shapes, rate limits, and callers.


---

## Resolved in the 2026-06-02 pass

Cleared from this registry (kept here briefly so they aren't re-investigated):

- **Auth Phase C (27-consumer `useAuth()` migration)** — done. 0 active
  `useAuth()` consumers; all on the `AuthPort` hooks. `FirebaseAuthProvider`
  removed.
- **Magic-link auth path removal** — done. No `sendMagicLink` /
  `signInWithMagicLink` / `isSignInWithEmailLink` anywhere; phone-OTP only.
- **In-process `serverProxy` calls → HTTP** — done. `server-proxy-inprocess.ts`
  deleted; every method is HTTP-bound (PR #411). The oembed route, public RSS
  feed, and org-prompts route all go through `httpImpl`.
- **`data-model.md` § AI Enrichment** — fixed to describe AI fields at
  `enrichments/replies/items/{id}` (Stage 4b-ii), not on `ReplyRecord`.
- **`auth-architecture.md` § reCAPTCHA / legacy provider** — reconciled to the
  finished state (all phone surfaces on the port; provider retired).
- **`docs/roadmap.md` § Future Features** — Gemini AI + Consumer Voicemail
  marked partially-shipped rather than purely speculative.
- **`signed-url-migration.md`** — obsolete original Phase 1/2/3 plan trimmed
  to a git-history pointer.
- **CLAUDE.md navigation gaps** — `auth-finalization-plan.md` (now deleted) and
  `post-roadmap-followups.md` (now folded here) nav entries cleaned up.

### Retired plan docs (deleted this pass; in git history)

- `specs/drafts/auth-finalization-plan.md` — auth workstream complete; end
  state lives in `specs/auth-architecture.md`.
- `specs/drafts/post-roadmap-followups.md` — May-2026 handoff; everything
  shipped except AT Proto 3c–3e and the loading-paradigm shift, both folded
  into this doc above.
- `specs/drafts/apps-web-service-shim-retirement.md` — superseded by
  `specs/data-separation.md`; its lone open items (3 in-process shims) are
  themselves resolved.
- `specs/drafts/post-cleanup-docs-pass.md` — the #378–#383 surface-cleanup
  doc pass it scheduled has shipped (`docs/API.md` reflects it).

### Moved

- `specs/client-caller-split.md` → `docs/decisions/client-caller-split.md`
  (historical decision record; Option B, 2026-04-26).

---

## Resolved in the 2026-06-02 (pass 2)

- **`fcm-token-store.ts` moved to outbound adapter layer** — moved from
  `apps/core-api/src/lib/` to `apps/core-api/src/adapters/outbound/firebase/`;
  import in `notifications.ts` and its test updated.
- **Pino logger injected into `packages/core` services** — `Logger` interface
  added at `packages/core/ports/logger.ts`; `UserService`, `PromptService`,
  `ReplyService`, `FeedService`, `RssService` all accept an optional `Logger`
  (default: `defaultLogger` / console). `core-services-firebase.ts` passes the
  pino instance to the four binding-layer-constructed services.
- **`as any` casts removed from 3 test files** — `resolve.test.ts`,
  `use-dashboard-data.test.ts`, and `triggers.test.ts` all migrated to
  `as unknown as T` / `vi.mocked()` patterns.
- **`getUserRecordByUid` implemented** — `notYetPorted` stub replaced with a
  real Firestore + `UserRecordSchema.safeParse` implementation in
  `users-dependencies.ts`. The `notYetPorted` helper removed (no remaining
  callers).
- **PR-F3b stage 5 verified complete** — `system-bluesky-identity.ts` has no
  `firebase-admin` import; `apps/web/src/app/api/v1/atproto/callback/route.ts`
  already routes writes through the system endpoint. The drift entry was stale.

---

## Resolved in the 2026-06-02 (pass 3)

- **AT Proto login — Phase I shipped (PR #552)** — Creators can now sign in
  with their Bluesky identity (`@handle.bsky.social`) via AT Proto OAuth.
  New users auto-derive a Vox Pop handle from their Bluesky handle and land
  directly in the dashboard. Existing users who had previously connected
  Bluesky are found by DID. Identity stays Firebase-backed (custom token
  bridge). SMS/phone OTP continues unchanged.
  Key files: `apps/core-api/…/system-atproto-signin.ts`,
  `apps/web/…/authorize-login/`, `apps/web/…/consume-token/`,
  `apps/web/…/complete-atproto-login/`, `packages/core/ports/auth-port.ts`
  (`did-oauth` variants), `apps/web/…/firebase-adapter.ts`.

---

## Resolved in the 2026-06-05 pass (pass 4)

- **Panel search / filter is shipped, not stubbed (PR #568)** — the old
  "Panel search / filter UI stubbed" entry was stale. All three dashboard
  panels have working search + filter/sort: Replies has **server-side** search
  (`useReplySearch` → `GET /api/v1/replies/search`) plus a View filter; People
  and Performance have client-side search + sort over the already-loaded list.
  `PanelControls.tsx` is the shared container for those wired inputs (the
  `TODO(search-filter-rework)` landmark was removed). PR #568 additionally
  fixed a cold-load auth-readiness race in `useReplySearch` (firing before
  sign-in → spurious 401 / "No matches").
- **Dashboard data hooks unified on one auth-gated query layer** — all four
  dashboard data hooks (`use-reply-feed`, `use-reply-search`, `use-dashboard-data`,
  `PeoplePageClient`) now go through shared `useAuthedQuery` /
  `useAuthedInfiniteQuery` wrappers (`apps/web/src/hooks/use-authed-query.ts`):
  identical transport (`authenticatedApi.getData`), the `signed-in` auth gate +
  hydrating-aware loading on every tab (closing the cold-load 401 race the
  `useReplyFeed` follow-up tracked), and consistent envelope unwrap. Also fixed a
  latent bug where `use-dashboard-data` read `res.replies` (the endpoint returns
  `{ data }`), silently yielding `undefined`. Backend auth posture was audited and
  already correct (every primary endpoint `requireAuth()` + viewer-scoped). Search
  strategy (Replies server / People+Performance in-memory) intentionally unchanged.
- **One-command local dev stack (PR #568)** — `npm run dev:stack` boots
  emulators + core-api + web + seed; `npm run doctor` preflights Node 22 /
  Java / ports. The old `dev:full`/`dev:emulators` scripts predated the
  core-api split and never started core-api. Runbook: `docs/local-dev.md`.
  Also fixed: the dev seed wrote reply transcriptions to the canonical
  `ReplyRecord` (silently stripped on read post-Stage-4) instead of
  `enrichments/replies/items/{id}`, so local reply search matched nothing.

---


---

## #2 — Push notifications wouldn't enable in the inbox app — resolved 2026-07-20

Closed by test: enablement verified working on `inbox.voxpop.audio` (product owner,
2026-07-20). The elimination record below is kept because three suspects were
disproved against production artifacts — **do not re-derive them.**

- **#2 — Push notifications won't enable in the inbox app.** Suspected fallout
  from the production URL change. `NEXT_PUBLIC_FCM_VAPID_KEY` is a secret in
  `apphosting.web.yaml:44`, and `use-notifications.ts` fails soft to
  "Notification configuration missing" when it's absent. A URL change doesn't
  invalidate an FCM token by itself, so the leading suspects are **the secret
  not being bound to the new backend** or **`/sw.js` not registering on the new
  origin**. Config diagnosis, not a code change — timebox it (~30m); if it isn't
  the secret binding, it's a rabbit hole and should be scheduled properly.

  > **Narrowed 2026-07-18 — suspect 1 (secret binding) is RULED OUT at the
  > config layer.** Checked while doing the #12 / lint work; no fix attempted.
  >
  > Two plausible mechanisms were chased and **both disproved**:
  >
  > 1. **`generate-sw.js` baking an empty Firebase config.** It reads the six
  >    `NEXT_PUBLIC_FIREBASE_*` vars at **build** time and, if they're missing,
  >    warns but **exits 0**, writing a `sw.js` whose config is empty strings —
  >    `hasFirebaseConfig` then goes false and `firebase.messaging()` never runs,
  >    killing background push silently. None of those six are in
  >    `apphosting.web.yaml`. **But** they are in the *base* `apphosting.yaml`,
  >    all six with `availability: [BUILD, RUNTIME]`. Not the cause.
  > 2. **The base/override merge not applying.** `apphosting.yaml` +
  >    `apphosting.web.yaml` are complementary, not duplicative, and merge only
  >    when the backend's **"Environment name" is literally `web`** — a
  >    backend-level setting that lives *outside the repo* and is exactly the
  >    kind of thing lost when a backend is recreated. Verified against the live
  >    backend (`apphosting_list_backends`): `vox-pop` has `environment: web`.
  >    Correctly set. Not the cause.
  >
  > So the override does apply and `NEXT_PUBLIC_FCM_VAPID_KEY` **is** declared,
  > with `BUILD` availability — which is the part that matters, since
  > `NEXT_PUBLIC_*` is inlined into the browser bundle at build. **Don't
  > re-derive this.**
  >
  > **What's left, in priority order:**
  >
  > - **The origin (now the leading suspect).** The `vox-pop` backend serves
  >   **three** domains: the default `…hosted.app` (2025-11-27),
  >   `inbox.voxpop.phonicfactory.com` (2026-06-20), and **`inbox.voxpop.audio`
  >   (2026-07-04)**. Service worker registrations, notification permission
  >   grants, and FCM tokens are **all origin-scoped** — none of them travel
  >   between those hosts. `use-notifications.ts:130` calls `getRegistration()`
  >   and only registers `/sw.js` when absent, so on a new origin it re-registers,
  >   mints a new token, and needs permission granted again. That matches both
  >   the symptom and the "production URL change" timing.
  > - **The secret's VALUE, not its binding.** Declared ≠ populated: the yaml can
  >   reference a Secret Manager entry that is empty, at a version the compute SA
  >   can't read. Check this only if the origin theory doesn't hold.
  >
  > **Cheapest next step (~2 min, no code):** on `inbox.voxpop.audio`, open
  > DevTools → Application → Service Workers. If `/sw.js` is registered and
  > `Notification.permission` is `default`, it's the origin story (and the fix is
  > product/UX — re-prompting moved users — not config). If the console shows
  > *"Notification configuration missing"*, it's the secret's value; go to
  > Secret Manager.
  >
  > **Not affected by the 2026-07-18 `sw-template.js` edit.** That change dropped
  > an unused `messaging` binding while deliberately KEEPING the
  > `firebase.messaging()` call, so it is behavior-preserving and fixed nothing
  > here. Noted because the timing invites the assumption. (Same for the
  > 2026-07-19 `try/catch` wrap in #741 — it only contains a throw on
  > *Push-less* origins; behavior on push-capable origins is unchanged.)
  >
  > ---
  >
  > **Narrowed again 2026-07-19 — BOTH remaining suspects are ruled out
  > empirically. The origin theory is the only one left standing.** Everything
  > below was checked against publicly-fetchable production build artifacts; no
  > DevTools session was needed and none of it required prod access.
  >
  > - **`sw.js` serving / empty config — RULED OUT.**
  >   `https://inbox.voxpop.audio/sw.js` returns **HTTP 200**, 6190 bytes,
  >   `application/javascript`, with a **fully populated** `firebaseConfig` (real
  >   `apiKey`, `projectId: vox-pop-simple`, all six fields). `hasFirebaseConfig`
  >   is therefore true and `firebase.messaging()` runs. The artifact served from
  >   `inbox.voxpop.phonicfactory.com` is **byte-identical** — both domains get
  >   the same build.
  > - **The secret's VALUE — RULED OUT.** This was the "check Secret Manager only
  >   if the origin theory fails" fallback; it can be closed without going there.
  >   `NEXT_PUBLIC_FCM_VAPID_KEY` is inlined into the shipped bundle
  >   (`/_next/static/chunks/1895-*.js`) as `l="BN2AZlEJBcgqIrNla6NLqsce6TJt…"`,
  >   and `l` is what feeds `{vapidKey: l}` at all three `getToken` call sites.
  >   Declared, populated, reaching the browser.
  >
  >   > ⚠️ **Do not misread the second VAPID-shaped string.** `chunks/5371-*.js`
  >   > contains `BDOU99-h67HcA6JeFXHbSNMu7e2yNNu3RzoMj8TM4W88…` — that is the
  >   > well-known **default key baked into firebase-js-sdk itself**, not ours.
  >   > It will look like a duplicate/conflicting key to the next investigator.
  >
  > **So the origin theory is now reached by elimination, not suspicion** — but
  > it is still *unproven*. One line in the console on `inbox.voxpop.audio`
  > discriminates the remaining cases:
  >
  > ```js
  > Notification.permission
  > ```
  >
  > - **`"denied"`** — the likeliest case, and **terminal in code**.
  >   `use-notifications.ts:126` calls `Notification.requestPermission()`, which
  >   on an already-denied origin resolves to `'denied'` **without prompting**;
  >   the user gets `toast('Notifications Denied')` and no path forward. That
  >   matches the reported symptom ("won't enable") better than `default` does.
  >   Fix is product/UX — detect `denied` and surface recovery instructions —
  >   **not** config, and not something app logic can re-prompt its way out of.
  > - **`"default"`** — milder origin story; the existing button should work and
  >   moved users simply need re-prompting.
  > - **`"granted"`** — origin theory is wrong too; move on to token
  >   registration or the `POST /notifications/register-token` round-trip.

## #8 — Reply AI scoring pipeline — resolved 2026-07-21

Sentiment / energy / engagement / `aiSummary` for replies. Built pull-first in
the BFF over several PRs (#744 consumer, #745 sweep + registry restructure), then
finished operationally on 2026-07-20/21. **Verified live end-to-end 2026-07-21:**
the current replies carry `aiStatus: 'complete'` with sentiment / energyLevel /
engagementScore / aiSummary / aiLabels populated; the Cloud Scheduler job returns
200 every 10 minutes.

### What was built (kept for the reusable lessons)

| | |
|---|---|
| `packages/shared/types/audio.ts` | `ProcessingStateSchema` — `processing` on the embed view |
| `reply-creation.ts` | sends `processing: { transcribe: true }` on create |
| `lib/reply-enrichment.ts` | `runReplyEnrichment(postId)` — the whole job as a function of a post id |
| `lib/reply-scorer.ts` | Gemini text→scores, injection hardening ported from `functions/src/services/aiService.ts` |
| `enrichment-queue.ts` | marks `aiStatus: 'pending'`, takes one optimistic shot |
| `lib/enrichment-sweep.ts` | `runEnrichmentSweep()` — batched, bounded-concurrency pass over the pending queue |
| `rest/system-enrichment.ts` | `POST /api/v1/system/enrichment/sweep`, system-auth |
| `ReplyAppEnrichmentRecord.aiAttemptedAt` | the sweep's fair-ordering key |
| `firestore.indexes.json` | composite index `(aiStatus ASC, aiAttemptedAt ASC)` |
| `scripts/backfill-reply-transcription.ts` | the backfill job |

**A blocker found in our own code while building:** `AudioEmbedViewSchema` didn't
model `processing` at all. Zod strips unknown keys, so the BFF was **silently
discarding stage state at its own boundary** — nothing downstream could
distinguish "transcript not requested" from "still pending". The pull path was
unbuildable until this was fixed.

**Decisions taken while building:**
- **Scored `text`, not `segments`** — the beta-sized choice.
- **Transcription is NOT copied into the enrichment record.** That slot stays the
  fallback for when Antiphony transcription is off; `composeReplyViews` reads
  Antiphony-first, so a copy would be a second source that goes stale whenever a
  stage re-runs.
- **Scoring lives in the BFF, not `functions/`** — text-in/text-out, never touches
  audio bytes, so the audio-storage/signing-ownership question didn't gate it.
- **`enrichAudio` in `functions/` deliberately NOT ported** — it bundles
  transcription *and* scoring against audio; reusing it would pay for
  transcription twice and produce two divergent transcripts per recording.
- **Failure posture: transient errors never write a terminal status.** A Gemini
  outage leaves the record `pending` for the sweep to retry. Only Antiphony's own
  `failed`/`skipped` writes a dead end.

> **The starvation trap, worth not re-introducing.** The obvious query —
> `where('aiStatus','==','pending').limit(100)` — returns docs in **id order**, so
> every pass claims the same first 100. One reply stuck at `pending` would starve
> every reply behind it, permanently and silently. The queue is ordered by
> `aiAttemptedAt` ascending, and `runReplyEnrichment` stamps that field **before**
> doing any work so the rotation survives a failed attempt. Firestore consequence:
> **ordering by a field excludes documents that lack it** — a record without
> `aiAttemptedAt` is invisible to the sweep forever, which is why
> `enqueueReplyEnrichment` seeds it at creation and the backfill writes it too.
>
> *(Live tail 2026-07-21: legacy `aiStatus: 'error'` docs from 2026-05 — the
> retired `gemini-2.0-flash` model — have no `aiAttemptedAt` and so are invisible
> to the sweep. Harmless: they point at replies nuked in F6, not live content.)*

> **Two Antiphony contract facts the backfill cost a failed run each to learn:**
> 1. **There is no global post listing.** `GET /api/v1/posts` 401s without
>    `X-Antiphony-Acting-Actor`; the inbox query is `?rootAuthor=<uid>` acting as
>    that uid, so "every reply" is the **union over creators**.
> 2. **Listing and mutating need DIFFERENT actors.** Listing acts as the inbox
>    owner; `PATCH` authority belongs to the **post's own `authorId`** (the
>    replier, not the creator). Acting as the inbox owner for both succeeds only on
>    a creator's *self-replies*.
>
> `PATCH` is **fire-and-poll, not fire-and-read** — at PATCH-receipt `transcribe`
> is `pending`; the sweep completes the job.

### Ops steps (all done)

1. **Cloud Scheduler `reply-enrichment-sweep`** (`*/10 * * * *`, `us-east4`, 300s
   deadline) — created paused 2026-07-20, **resumed / ENABLED**; returns 200 each
   pass (verified 2026-07-21). ⚠️ Its auth header is a **literal copy** of
   `SYSTEM_AUTH_TOKEN`, not a reference — a rotation must explicitly
   `jobs update http --update-headers` or the sweep silently 401s. Pipe gcloud
   output through `grep -viE "authorization|bearer"` (it echoes headers).
2. **`GEMINI_API_KEY`** — bound to `vox-pop-api` from Secret Manager; confirmed on
   the serving revision with a non-zero payload. Missing-symptom is
   `[enrichment-sweep] scoring not configured` on every pass.
3. **Firestore index** `(aiStatus, aiAttemptedAt)` — deployed and live.
4. **Backfill** — run 2026-07-20; all replies in the corpus opted into
   transcription, scored on the sweep's first pass.

### Antiphony webhook — spec'd, NOT built (still open; carried forward)

A `spec/enrichment-webhooks` branch in `bbthorson/antiphony` has a design doc
(proposed 2026-07-19) with **no implementation**. The sweep is a **permanent
peer**, not a casualty of the webhook — delivery is best-effort, no queue, no
dead-letter, "more likely lost than duplicated". When the webhook ships it **swaps
the trigger, not the logic**: verify HMAC-SHA256 over the raw body
(`X-Antiphony-Signature`, per-tenant secret — needs a raw-body Hono route), then
call the same code the sweep calls. Dedupe rule is **"latest wins", keyed on
`(postId, stage)`, tiebreak on `occurredAt`** — a repeated `(postId, stage)` after
a byte-mutating stage re-runs is a *new* artifact, not a duplicate to suppress.
Payload types will NOT ship via `@antiphony/shared`; define them locally. **No
deploy signal to poll** — the only signal is the Antiphony repo.

## Firestore index drift — resolved 2026-07-21

`firestore.indexes.json` had drifted into being **aspirational** rather than
descriptive: index/rule deploys in this repo are deliberately manual (the CI
workflow is intentionally broken), so nobody ran them and the file diverged from
live in both directions. Found 2026-07-20 while deploying the #8 sweep index —
`firebase deploy --only firestore:indexes` created **six** indexes, five of which
had sat undeployed (two for ~a year).

- **2 × `items` COLLECTION_GROUP** (telephony connector-config reverse lookup) —
  legitimate, had been missing since 2026, now live.
- **3 × `posts` + 5 × (`prompts`/`replies`)** — stale: they indexed collections
  this project no longer writes (canonical posts/prompts/replies moved to
  Antiphony; core-api deleted in Stream 4 E2). Evidence they were dead: the BFF
  never field-queries those top-level collections, and the only remaining
  `prompts`/`replies` access (in `functions/` + scripts) needs no composite (no
  `orderBy` anywhere in `functions/`). **Removed from the file, then deleted from
  live** — the live composite list is now exactly **3 `items` indexes** (confirmed
  2026-07-21).

> **Worth a guard.** The failure mode is silent both ways — a needed index missing
> until a query fails in prod, and dead indexes accumulating unnoticed. A CI check
> diffing `firestore.indexes.json` against `gcloud firestore indexes composite
> list` would catch both. Not built.

## Architecture Drift #3 — workspace packages via stale built `dist/` — resolved 2026-07-21

`@antiphony/shared`, `@vox-pop/embed-ui`, `@vox-pop/design-tokens` (and
`@vox-pop/hosted`) are consumed through their built `dist/` — `main`/`types` point
there and those dirs are gitignored — so editing a package's source didn't update
what downstream saw until a rebuild. Fixed in two halves.

**Cheap half (2026-07-18) — startup freshness.** Root `build:packages`
(design-tokens → shared → ui → embed-ui → hosted, dependency order), hooked as
`pretypecheck` and `predev:stack`. `npm run typecheck` and `npm run dev:stack` can
no longer read a stale `dist/` (~7.5s cost; CI unaffected). A probe export
reproduced the phantom `error TS2305` on a stale dist and typechecked clean through
the hook. Also fixed `packages/hosted/dist/` never being gitignored.

**Live half (2026-07-21) — Approach A.** The batch hook only covered startup;
editing package source *while `dev:stack` ran* still served the old `dist`. Added a
`watch` script per `dist/`-built package (`tsc --watch` for the four tsc packages,
`tsup --watch` for `@antiphony/shared`'s dual build) under a root `dev:packages`
aggregator, wired as a fourth `concurrently` process in `dev:stack`. Both watchers
verified to rebuild on a real source change.

> **The one honest caveat.** `apps/web`/`apps/public` (`next dev`) pick up the
> refreshed `dist/` and HMR — the primary win. The BFF (`tsx watch`) **ignores
> `node_modules` by default**, so it does *not* auto-restart on
> `@antiphony/shared`/`@vox-pop/hosted` changes — but the dist is now fresh, so a
> BFF restart picks up the new code with no manual `build:packages`. If ever felt,
> Approach B (source path-mapping) or a BFF `tsx watch` include is the follow-up.
> Approach B was rejected up front — needs per-consumer bundler config and can't
> naively map `@antiphony/shared`'s dual CJS/ESM `exports`. Design write-up:
> `specs/drafts/dx-tsconfig-path-mapping.md`.

---

---

## ✅ Closed 2026-08-06

### Auth-SDK ownership: one module owns the Firebase Auth SDK — ✅ closed 2026-08-06

The last piece of the Drift #7 thread. Recorded as an optional tidy-up and done
the same day, because the payoff turned out to be enforceability rather than
tidiness.

**The question behind it was whether to merge `user-auth.ts` into
`user-identity-write.ts`. The answer was no.** The two split by *system of
record* — the Firebase Auth record vs. the `users`/`handles` Firestore
documents — and that seam is worth keeping: they have different consistency
semantics, and Open Design Question #6 (auth adapter swap) would move only the
Auth half. A ~500-line module spanning two backends is harder to reason about
than two focused ones.

**What was actually wrong was that the seam leaked.**
`user-identity-write.ts` reached for `getAdminAuth()` in two places, so "which
module owns the Auth SDK?" had no answer — which is what made merging them look
attractive in the first place. Both now delegate:

- `ensureUserForPhone` → `findOrCreateAuthUserByPhone(phoneNumber)`. The whole
  auth-record dance moved, not just the SDK calls: the `auth/user-not-found`
  narrowing and the `auth/phone-number-already-exists` race recovery are
  auth-record concerns and now live with the auth record. What stays behind is
  the Firestore transaction, which is all that function should ever have been
  about.
- `deactivateUser` → `revokeUserSessions(uid)`.

The dependency now runs one way — Firestore stores → auth store, never back —
and an auth-adapter swap has a single blast radius.

**Enforced, not just documented.** `vox-pop/no-firebase-data-access` is now
applied to `src/adapters/outbound/**` as well, configured differently from the
inbound case: Firestore access is the entire point of that layer, so
`getAdminDb` and the SDK packages are unrestricted (`allowPackageImports: true`),
and only `getAdminAuth` is fenced, with `user-auth.ts` itself ignored. Adding
that needed two things from the rule — the `allowPackageImports` option, and a
configurable `guidance` string, because the default message tells you to move
code *into* the outbound layer, which is unhelpful advice when you are already
in it. Verified by reintroducing a violation: it errors, with the right message.

`lib/` stays out of scope deliberately. `lib/auth/session-verifier.ts` verifies
tokens as auth infrastructure — the same category as `lib/firebase-admin.ts`
itself, and the same reasoning that left `lib/idempotency.ts` and
`middleware/rate-limit.ts` alone in the original cleanup.

### Phone-OTP user provisioning implemented twice — ✅ closed 2026-08-06

Created and closed the same day, as the one follow-up the Drift #7 cleanup left
behind. That pass was code motion, so it moved `auth-otp.ts`'s inline user
provisioning into `user-identity-write.ts` verbatim rather than folding it into
the `ensureUserForPhone` already sitting there — unifying two divergent
provisioning paths on a live login route is a behaviour change and wanted its
own decision.

**Resolved by deleting the duplicate.** `auth-otp.ts` now calls
`ensureUserForPhone`, the same function telephony uses. That equivalence was
always the intent — the function's own docblock argued that a voicemail and a
web OTP sign-in from one number must resolve to one uid — but the OTP route had
been quietly reaching that outcome by a different route with different bugs.

**What the OTP copy got wrong**, all fixed by the switch:

- **A bare `catch` around `getUserByPhoneNumber`** treated *any* lookup failure
  as "no such user, create one". A transient Firebase error would therefore mint
  a duplicate account for an existing user. `ensureUserForPhone` narrows the
  catch to `auth/user-not-found`. This was the one with teeth.
- **No handling for `auth/phone-number-already-exists`**, so two concurrent
  sign-ins from one number surfaced an error instead of both resolving to the
  winner's uid.
- **An incomplete seeded document** — it omitted `id` and `handle`, which
  `UserRecordSchema` requires, and wrote `status: 'active'` + `updatedAt`
  instead.

**Why the document-shape change is safe**, checked before making it: the only
read of `status` anywhere is `userData.status === 'deactivated'`
(`user-profile-read.ts:51`), and `UserRecordSchema` defaults `status` to
`'active'`, so an absent field parses as active. The fields gained (`id`,
`handle`) are required by the schema; the fields lost are defaulted or unread.
The new shape is strictly more valid than the old one.

`auth-otp.test.ts`'s Firestore mock gained a `runTransaction` stub, since
`ensureUserForPhone` seeds transactionally. 660/660 BFF tests pass.

### Architecture Drift #7 — Firestore access in the BFF's inbound REST layer — ✅ closed 2026-08-06

Found and fixed the same day, while checking Drift #1's claim that "the BFF keeps
all Firebase wiring in `adapters/outbound/firebase/`." **That claim was false.**
Eight inbound route handlers under `adapters/inbound/rest/` were calling
`getAdminDb()` / `getAdminAuth()` and running Firestore reads and writes inline,
with `admin.firestore.FieldValue.serverTimestamp()` written straight into the
handler body. The hexagonal boundary the BFF is organized around had eight holes
in it and the registry asserted the opposite.

**All eight are closed.** `adapters/inbound/rest/` now contains no
`firebase-admin` import and no `getAdminDb`/`getAdminAuth` call. The one
remaining reference is `auth-otp.ts`'s `isUsingEmulator` — an environment
predicate, not a data handle, and correctly left where it is.

**Why it was cheap, which is the part worth remembering.** There is no DI
container in the BFF and none was needed: the existing outbound adapters call
`getAdminDb()` themselves (`fcm-token-store.ts`,
`connector-config-dependencies.ts:1`). "Move it behind an adapter" was code
motion into a named module, not dependency inversion. The old entry's framing —
"blocked on service-to-service DI" — had never been checked against the code.

The route-level tests mock `lib/firebase-admin.js`, so the new stores are
exercised *through* those same mocks and the suites kept passing across the move.
**660/660 BFF tests pass**; the only test edited was
`system-atproto-signin.test.ts`, and only because the route now delegates its
orphan cleanup (the assertion moved from the Firestore batch to
`purgeOrphanedUser`, which is the right level for a route test anyway).

**What moved where:**

| New / extended | Owns |
|---|---|
| `atproto-oauth-store.ts` *(new)* | The three AT Proto OAuth collections — state, session, mobile handoff: document shapes, both TTLs, timestamp normalization, every eviction, the single-use `runTransaction` and the constant-time verifier check |
| `user-auth.ts` *(new)* | Firebase **Auth-record** operations — custom tokens, auth-user create/delete, session-cookie minting, and the active-org custom-claim read-modify-write |
| `user-badge-counters.ts` *(new)* | The two notification-badge counters on `users/{uid}` |
| `user-sip-enrichment.ts` *(new)* | The `users/{uid}/enrichment/sip` existence read |
| `user-identity-write.ts` *(extended)* | Gained `purgeOrphanedUser` (failed-signup rollback) and `ensureUserForPhoneOtp` |

**Three judgment calls, recorded so they aren't re-litigated:**

- **`createSessionCookie` was extracted too, reversing an earlier call to leave
  it.** The argument for leaving it was that `system-auth-mint.ts` does nothing
  else, so an adapter would be one line of indirection. The argument that won:
  "no Firebase SDK in the inbound layer" is a bright line an ESLint rule can
  hold, and one sanctioned exception costs more than the line saves. Error
  *interpretation* (mapping `auth/*` → 400 `INVALID_ID_TOKEN`) stayed in the
  route, where it belongs.
- **`lib/idempotency.ts` and `middleware/rate-limit.ts` were left alone,
  deliberately.** They touch Firestore directly and should: they're
  infrastructure, the same category as `lib/firebase-admin.ts`, not domain logic
  leaking into a route.
- **The phone-OTP duplication was preserved rather than unified** at the time,
  because this was a code-motion pass and unifying two divergent
  user-provisioning paths is a behaviour change on a live login route. It was
  taken as its own decision immediately after and **is now closed** — see the
  entry directly above.

**The boundary is now lint-enforced (added 2026-08-06).**
`vox-pop/no-firebase-data-access` (`eslint-rules/no-firebase-data-access.mjs`)
errors on `firebase-admin` imports and on the `getAdminDb` / `getAdminAuth` /
`getAdmin` handle accessors, scoped by the BFF config to
`src/adapters/inbound/**` (tests excluded — they mock `lib/firebase-admin.js`
by design, and that mock is what made this refactor verifiable). Verified both
ways: clean on the current tree, and it fires on a reintroduced violation.

Two things it deliberately permits, both configurable: type-only imports (no
runtime coupling, and banning them pushes people toward `any`) and
`isUsingEmulator` (an environment predicate, not a database handle — `auth-otp.ts`
legitimately branches on it).

**Also fixed while adding it:** the `eslint-rules/*.test.mjs` suites were never
running in CI — `eslint-rules/` isn't a workspace, and `npm test` is
`--workspaces --if-present`, so the three pre-existing rule tests had been
silently unexecuted. Root `test` now runs `test:eslint-rules` first; all four
pass.

### `ListenDot` / `ReplyDot` convergence — ✅ closed 2026-08-06

Raised by Brad 2026-07-28 ("they should be extremely similar — they share
components"), re-verified still open 2026-08-05, closed the next day. All three
duplications are gone and the package that houses them now has a test runner.

**1. `ReplyDot`'s review phase re-implemented `ListenDot` — folded.** The review
phase now renders a real `ListenDot` (`subject="your recording"`), so
`audioPlaybackRef` / `isPlayingBack` / `handlePlayback` and the teardown
duplicated across `handleDiscard` and the unmount effect are deleted. Audio
playback is written **once** in this repo now, down from three times.

That fold paid off immediately, which is the argument for doing this kind of
work at all: `ReplyDot`'s copy carried its own version of the
unhandled-`play()`-rejection hazard fixed on `ListenDot` a day earlier —
`play().catch(console.error)` — so a failed preview logged to the console and
left the button dead. It inherited the retryable error state for free.

**2. Asymmetric `DotMark` ownership — resolved with `AudioDot`, not by moving
the wrapper.** The obvious fix (give `ListenDot` its own `DotMark`, matching
`ReplyDot`) is wrong, and it's worth recording why: two of the four call sites
(`PublicPrompt`, `EmbedPrompt`) render a **"Text-only prompt"** placeholder
inside that same circle when a prompt has no audio. The dot has to outlive the
player, so the player can't own the dot. `AudioDot` (`DotMark` + `ListenDot` +
an optional `fallback`) owns that choice instead; all four call sites now pass
one component. `ReplyDot` keeps its own `DotMark` as the documented exception —
its review flank buttons must escape `DotMark`'s `overflow-hidden`.

**3. Sizing drift — one module.** `dot-metrics.ts` holds the control/glyph sizes
both components had landed on independently in the same "Bug 4" pass, plus the
canonical dot diameters as `DOT_SIZE` presets (callers were re-typing
`w-40 h-40` and the `size-[clamp(…)]` expressions). Two sizes became
*derived* rather than constant: the playback glyph is a clamped fraction of the
measured dot (so it survives the review preview and any future compact dot
instead of overflowing), and Lucide's `Play` optical-centering offset is now
`icon/6` — `ml-2` and `ml-0.5` were two hardcoded approximations of that one
number at two different icon sizes.

**Two live bugs surfaced by doing it**, both fixed in the same pass:

- **The playback error notice was invisible everywhere it shipped.** The
  `role="status"` message added to `ListenDot` on 2026-08-05 is positioned
  *below* the dot (`top-full`) — and every real consumer mounts `ListenDot`
  inside `DotMark`, which is `overflow-hidden`. It was clipped at all four call
  sites. `ListenDot` now takes an `onError` sink (mirroring `ReplyDot`'s), and
  `AudioDot` renders the message as a sibling of the circle. Regression-tested
  by asserting the notice is *not* a descendant of the clipped element.
- **`describePlaybackError` misclassified every rejection in some
  environments.** It read the name via `err instanceof Error`, but
  `DOMException` doesn't inherit from `Error` everywhere (jsdom's doesn't), so
  the classification silently fell through to the generic message — including
  for the benign `AbortError`, which would then accuse a listener of a failure
  that didn't happen. Now read structurally.

**`packages/embed-ui` has a test runner (vitest + jsdom + testing-library).**
The package shipped without one, which is why the most stateful UI in the repo
had nowhere to put a regression test. 13 tests cover the accessible names, the
play/pause toggle, all three `play()`-rejection classes, the `onError` routing,
`AudioDot`'s fallback branch, and `ReplyDot`'s record → review → discard walk.
Tests are excluded from the build tsconfig (apps/public scans `dist/` for
Tailwind class names) and typechecked via `tsconfig.test.json`.

**Untouched deliberately:** the `HairlineRipple` dual interface (`peaks` +
`progress` for playback, live `analyser` for recording) — that seam is the
pattern working. The review preview passes no `peaks` (the recorder returns a
blob, not an analysis), so the ripple stays off there and the progress sweep
carries playback alone.

### Per-prompt / profile OG images — ✅ restored 2026-08-06

Found 2026-08-02 auditing the Astro migration, re-verified 2026-08-05, shipped
2026-08-06. Both `opengraph-image.tsx` handlers had been deleted with no
replacement (`next/og` cannot run on Workers), so **every shared prompt and
profile link unfurled with no image** and oEmbed had dropped `thumbnail_url`.

Rebuilt on **satori + resvg-wasm** at `/og/{handle}.png` and
`/og/{handle}/{promptId}.png`, with the card layouts ported from the deleted
handlers (recoverable at `8f072f8^`) — a restoration, not a redesign.
`thumbnail_url` is back with the width/height pair the oEmbed spec requires,
and the layout now also emits `og:image:width`/`height`/`alt` plus
`twitter:card`.

**The registry predicted the risk correctly — "the stack, not the logic" — but
named the wrong parts.** All four failures were found by running `wrangler dev`
against real workerd, and none would have shown up in a Node test:

1. **satori's bundled yoga can't run on Workers.** The default entry embeds
   yoga's binary and compiles it at runtime; workerd forbids that outright
   (`CompileError: Wasm code generation disallowed by embedder`). Fix:
   `satori/standalone`, which omits the embedded copy, plus the `satori/yoga.wasm`
   it ships for the purpose. resvg was never the problem — `initWasm` already
   takes a module.
2. **`init()` takes the yoga BINARY, not a Yoga instance.** Passing a constructed
   instance (built via `yoga-wasm-web`, a detour that turned out to be
   unnecessary) fails at runtime with `WebAssembly.instantiate(): Argument 0
   must be a buffer source` — a memorably unhelpful way to learn the signature.
3. **`Rubik-Regular.ttf` was a variable font wearing a static name.** It carries
   `fvar`/`gvar`/`avar`, and satori's opentype fork throws parsing the axis
   table, which killed every card *after* the WASM problems were solved. Fixed
   by instancing it to wght=400 with `fonttools varLib.instancer`: 360 kB → 212 kB,
   all 885 codepoints kept. **Not subset** — card text is user content and can be
   any script. The note now lives on `BRAND_FONTS` in `packages/ui/src/config/brand.ts`.
4. **`@{handle}` is two children.** Satori requires explicit `display: flex` on
   any element with more than one child, and a string next to an expression is
   two. This one *was* caught by the new tests rather than by workerd, which is
   the argument for having them.

**Fonts are fetched, not bundled** — through the Workers `ASSETS` binding, so the
request never leaves the isolate — against the registry's advice to embed them.
Embedding would have put 250 kB into the one budget with a hard ceiling to save
an in-isolate read. The `AssetFetcher` seam that makes this configurable is also
what lets the tests render from disk with no server.

**Sizes, since the registry asked for them before the design.** Worker script
490 kB → 686 kB gzipped, plus yoga (28 kB) and resvg (950 kB) as separate emitted
assets: ~1.66 MB against the 3 MB limit. Cards are cached
`s-maxage=86400, stale-while-revalidate=604800`.

**Degradation is two-tier, deliberately.** A card we can't *compose* (a BFF read
failed, the handle doesn't resolve) still renders — as the brand card. A card we
can't *rasterize* redirects to the static app icon. Neither 500s: the page has
already told the crawler an image exists, and crawlers cache failures. A 404
page emits no `og:image` at all.

The static-fallback escape hatch the registry offered was not needed.

## ✅ Moved out 2026-08-05

A second cut of [`docs/tech-debt.md`](../tech-debt.md), on the same rule as the
2026-07-20 one: **the live registry holds only open work.** Eight sections moved
here in one pass, taking it from 1,160 lines back to ~670. Seven had already
closed and were left in place as ✅ rows — which is exactly how the registry
grew back toward unreadable. The eighth (reply deletion) was **dropped by
product decision** rather than fixed.

Nothing below is open. Each entry keeps its full diagnosis, because in most of
them the *diagnosis* is the durable part — three record why an obvious fix was
wrong, and two (Relationships, XFF) are worth reading as examples of a
prediction being confirmed by prod data rather than by argument.

| Section | Was | Closed |
|---------|-----|--------|
| Telephony deploy | Launch blocker | 2026-08-05 — verified by real call traffic |
| Relationships tab surfaces nothing | Explained, waiting on an observation | 2026-08-05 — populated on its own, as predicted |
| Reply read-state (mark-unread) | `[issue]` | 2026-08-05 (#806) |
| Reply deletion | `[issue]` | 2026-08-05 — **DROPPED**; archiving is the triage action |
| XFF trusted-proxy hop count | Needed a prod observation | 2026-08-05 — 3-entry chain confirmed, 2 hops correct |
| CRM notes/tags 404'd silently | `[issue]` | 2026-07-25 — folded into the BFF |
| **#8b** video + waveform | Product decision + dead code | 2026-07-21 |
| **#4b** new-prompt creation redesign | `[issue]` | 2026-07-26 |

### Telephony — deployed, wired, and verified by real calls — ✅ closed 2026-08-05

`apps/telephony/` is a complete hexagonal Hono deployable (adapters, middleware,
its own `system-auth`, tests) whose only upstream is the BFF.

**Correction (2026-07-24): it IS deployed.** The Cloud Run service
`vox-pop-telephony` (us-east4) was hand-deployed 2026-07-22
(`COMMIT_SHA=manual-428b27a2`); `/health` and `/` both answer as
`vox-pop-telephony`. What was still missing on 2026-07-24 was the *deploy
automation* and the *Twilio wiring* — both now partly closed (see checklist).
Twilio number acquired 2026-07-24 (`<TWILIO_PHONE_NUMBER>`, `TWILIO_PHONE_NUMBER` secret
v1).

**Own backend confirmed correct (2026-07-20).** Three reasons, not just tidiness:
`/webhooks/sip` is a public unauthenticated Twilio-facing route and shouldn't
share a service with the authenticated app API; its latency profile is different
("the user is on the phone"); and it needs Twilio credentials the BFF shouldn't
hold.

**Deploy to Cloud Run, not App Hosting.** `apps/telephony/apphosting.yaml`
self-describes as a "mirror of `apps/core-api/apphosting.yaml`" — and core-api was
deleted in Stream 4 E2. The BFF already migrated App Hosting → Cloud Run.
Following the dead service's pattern would also re-adopt App Hosting's
base/override merge, which depends on an out-of-repo "Environment name" setting.
Telephony is the same shape as the BFF (Hono + esbuild), so `deploy-telephony.yml`
is close to a copy of `deploy-bff.yml`.

#### Launch checklist

- [x] **`deploy-telephony.yml` → Cloud Run (2026-07-24)** — near-copy of
      `deploy-bff.yml`; builds `./Dockerfile.telephony` via the `--source .`
      Cloud Build path (the workflow copies it over `./Dockerfile` in its
      ephemeral checkout, since `--source` only builds a root file literally
      named `Dockerfile` and that one is the BFF's). `apps/telephony/apphosting.yaml`
      retired in the same change.
- [x] **Twilio secrets in Secret Manager (2026-07-24)** — all three
      (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) exist
      with enabled v1 values, automatic replication.
- [x] **Bind the Twilio secrets onto the `vox-pop-telephony` service (2026-07-24).**
      Granted `roles/secretmanager.secretAccessor` on each Twilio secret to
      `firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com` (their
      IAM policies were empty), then `gcloud run services update
      vox-pop-telephony --update-secrets=…` (merge — `SYSTEM_AUTH_TOKEN` preserved).
      Revision `vox-pop-telephony-00002-vnd` serves 100%; all four secrets mount and
      `/health` is green (the clean start proves the compute SA can read them).
- [x] **`NEXT_PUBLIC_TELEPHONY_BASE_URL` into `apphosting.web.yaml` (2026-07-24)** —
      set to `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app` (`BUILD` + `RUNTIME`,
      beside `NEXT_PUBLIC_VOXPOP_API_BASE_URL`). **Effective on the next inbox App
      Hosting build** — it's a `NEXT_PUBLIC_*` var inlined into the client bundle, not
      a live toggle. Was the silent-404 landmine: unset, `client.ts` falls back to
      same-origin and `CallForwardingSetup` would 404 against `inbox.voxpop.audio`,
      which serves no such route.
- [x] **PR-E4: Twilio-facing webhook ingress (2026-07-24).** Twilio now calls
      telephony directly, authenticated by request signature. Added
      `middleware/twilio-signature.ts` (`requireTwilioSignature` — validates
      `X-Twilio-Signature` with the bound `TWILIO_AUTH_TOKEN`, stashes the parsed
      form on `c.var.twilioForm`), swapped it for `requireSystemAuth` on all four
      `/webhooks/sip` routes, deleted the now-dead inbound `system-auth.ts`, fixed
      the IVR callback URLs (`/api/v1/webhooks/sip/*` → root `/webhooks/sip/*`),
      and pointed the out-of-band webhook URLs (dedicated-number voice URL,
      verify-callback) at the new `getTelephonyBaseUrl()` instead of apps/web.
- [x] **`TELEPHONY_PUBLIC_BASE_URL` set (verified 2026-08-05)** — reads
      `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app` on the live service,
      alongside `TELEPHONY_AUDIO_FUNCTION_URL`.
- [x] **`ALLOWED_ORIGINS` set (verified 2026-08-05)** — the CORS allowlist for
      browser-direct dashboard calls is present on the service and includes
      `https://inbox.voxpop.audio`, so the Settings → call-forwarding preflight
      passes. Note the value still lives **only** on the Cloud Run service —
      telephony deploys via `gcloud run deploy` (App Hosting retired), so there is
      no committed source of truth and no sibling carries a copy (the
      relationships service, which used to commit its list in an `apphosting.yaml`,
      folded into the BFF 2026-07-25). Canonical value in
      [`docs/telephony-setup.md`](../telephony-setup.md) § Deploy prerequisites
      (item 3).
- [x] **Point the Twilio console webhook at `…/webhooks/sip` (confirmed 2026-08-05)**
      — not verifiable from the repo or from `gcloud` (it lives in the Twilio
      console), but the service logs prove it: Twilio would never have reached
      `/webhooks/sip` otherwise. See [`docs/telephony-setup.md`](../telephony-setup.md)
      § Deploy prerequisites.
- [x] **End-to-end verified (confirmed by Brad 2026-08-05; logs date it earlier).**
      The `vox-pop-telephony` service log carries the whole loop, five times over:
      `[IVR] voicemail written as a reply post` ×5 and `[IVR SMS] Invite sent` ×5,
      plus one `[Twilio] Placed verification call`. Real calls arrive, get routed
      by the IVR, land as reply posts in the inbox, and the caller gets the
      follow-up SMS.

**✅ Closed 2026-08-05.** The service is deployed, *current* (revision built from
`7ca4d867`, 2026-08-05T02:33Z), all four secrets bound (`SYSTEM_AUTH_TOKEN` + the
three Twilio values), `TWILIO_PHONE_NUMBER` = `<TWILIO_PHONE_NUMBER>`, and verified by real
traffic. The earlier Twilio error-22300 blocker (account couldn't provision
long-code numbers) is resolved.

**One behaviour worth knowing, working as designed.** Over the same log window,
`[audio] prompt audio is not a Twilio-playable type` fired 10×, but
`[IVR] rendition not ready; warming cache and speaking title this call` only 2×.
Read together that says: the creator's raw prompt audio is **never** directly
playable by Twilio (it's WebM/Opus), so *every* call depends on the rendition
service — and it's working, hitting cache 8 times out of 10. The 2 misses are the
documented first-call-after-a-prompt-changes degradation (`ivr-service.ts:289`),
where the caller hears the title spoken rather than the recording. Not a bug, but
it means the rendition service is load-bearing for telephony, not a fallback. It's
the same raw-WebM/Opus root cause as the live registry's
[§ Data export](../tech-debt.md#data-export--promised-in-the-privacy-policy-doesnt-exist--issue)
"transcode on download".

Note `ConnectorTypeSchema` is `z.ZodEnum<["telephony"]>` — telephony is still the
*only* connector type, so the BFF's connector control plane serves exactly one
connector. That's now a shape observation rather than a risk: the one connector
works end to end.

### Relationships tab surfaced nothing — ✅ closed 2026-08-05, it populated on its own

Recorded 2026-07-21 after the tab was observed empty. **Two causes; the first is
not a bug (self-resolves), the second was and is now fixed (2026-07-22).** Don't
chase the whole thing as one.

**Confirmed empty in prod:** the `people` collection has zero documents
(`firestore list people` → `{}`, 2026-07-21).

#### Cause 1 — the projection is write-time-only with no backfill (expected)

The tab reads `GET /api/v1/people` (`people.ts`), which lists a **write-time
rollup** at `people/{ownerUid}/items/{personUid}` maintained by
`recordPersonReply` in `people-projection.ts`. That file documents "No backfill"
by design: the legacy content was nuked (F6), so the projection **starts empty
and only fills from replies written through the BFF after it deployed.**

Two things keep it empty today (both per the archived #8 backfill notes in
[the #8 entry above](#8--reply-ai-scoring-pipeline--resolved-2026-07-21)):
- **All existing replies predate the projection.** The #8 backfill counted
  exactly **3 replies in the whole corpus**, all pre-cutover (that's why the
  transcription backfill had to reach for them). None flowed through
  `createReplyOrchestrated` after F5, so none were ever recorded.
- **Self-replies never count.** `recordAudienceReplyBestEffort` skips
  `ownerUid === authorUid` (answering your own prompt doesn't add you to your own
  audience). Of those 3 replies, **2 are self-replies**, so even a hypothetical
  backfill would yield at most one row.

**This resolves itself:** the tab fills from the first genuine (non-self) reply
created through the BFF. No action — it's the nuke-and-reseed posture working as
designed. If a backfill is ever wanted, it can't read Firestore (the reply docs
are gone — same lesson the #8 backfill learned); it would have to walk Antiphony
replies per creator and call `recordPersonReply`.

#### Cause 2 — anonymous-caller replies got silently dropped — FIXED 2026-07-22 (`[issue]`)

`people.ts` drops any replier without a hydratable `users/{uid}` profile
(`if (!profile) return []`). The original framing here — "phone/lite repliers get
dropped, gated on the unbuilt phone→authorId hydration" — turned out to be
**mostly stale**: that hydration shipped as `ensureUserForPhone`
(`user-identity-write.ts`, Stream 4 F7 C), which seeds a real `users/{uid}` doc
(`handle: ''` + `phoneNumber`) for **every caller-ID'd caller**, precisely so the
People join hydrates. A phone reply with caller ID already surfaces correctly and
renders its number via `PersonListItem`'s `isLiteUser` branch.

The genuine residual was **narrower**: a caller who *withholds* caller ID.
`resolveCallerUid` (`ivr-service.ts`) attributes those to the shared
`ANONYMOUS_REPLIER_UID` sentinel (`'guest_sip'`), which has **no `users/` doc by
design** — an unknown number can't be a person. That reply still got recorded in
the rollup (`recordPersonReply({ personUid: 'guest_sip' })`) and then dropped at
hydration: correct count written, zero rows shown, no error — the same silent-drop
shape as the config-absent bugs elsewhere in this doc.

**Fix (2026-07-22):** the sentinel moved to `packages/shared`
(`ANONYMOUS_REPLIER_UID` in `types/records.ts`) so telephony and the BFF agree on
the exact string; `people.ts` now synthesizes a minimal **"Anonymous"**
`ProfileView` for that sentinel only (no handle, no phone → the UI's
`handle || 'Anonymous'` fallback applies), while **every other** missing profile
(a deactivated/deleted real user) still drops as before. Product decision (Brad,
2026-07-22): an anonymous caller *does* appear as a single "Anonymous · N replies"
row rather than being invisible. No live impact was ever reachable — telephony is
undeployed and the `people` collection is empty — so this was latent hardening for
launch.

#### Closed 2026-08-05 — Cause 1 resolved itself, exactly as written

Confirmed in prod: `people/` now holds **one owner document with three person
rows** (`people/sLhaGag…/items/`, `totalReplies` 1 / 2 / 1 = four replies), the
oldest created **2026-07-30T01:23Z**. On 2026-07-21 the same collection returned
`{}`.

That is the predicted mechanism running, not a fix: the projection filled from
the first genuine non-self replies written through the BFF after it deployed —
which is to say, from the real telephony calls that also closed § Telephony
above. No
backfill was ever written, and none is now needed.

Cause 2 (the anonymous-caller silent drop) was fixed 2026-07-22 and is **still
unexercised** — all three rows are caller-ID'd users with real `users/{uid}`
docs, none is the `guest_sip` sentinel. The fix stands as shipped hardening; the
first withheld-caller-ID voicemail will be its first live test.

### Reply read-state — mark-unread — ✅ fixed 2026-08-05 (#806)

Raised 2026-07-25 while wiring the web mark-read path (finding **R2** in
`docs/ux-audit-2026-07.md`); closed 2026-08-05.

**What was wrong.** `POST /api/v1/replies/{postId}/read` set `readAt` on the
reply's enrichment doc and the composed view derived `isRead` from it
(`composed-reply-view.ts:81`), but nothing could clear it. Since the inbox marks
a reply read *on selection*, read-state was a real user-visible property and a
one-way one: a misclick permanently cleared the unread flag, the **Unread** view
filter could only ever shrink, and the web side deliberately shipped no undo
rather than a control that couldn't work.

**How it was fixed.** Three pieces:

1. **The port learned to clear a field.** `ReplyAppEnrichmentUpdate` is now
   three-state — omit (leave alone), set, or `null` (clear). The Firebase
   binding maps `null` to `FieldValue.delete()`. Storing a literal null would
   have read back correctly (the record schema declares `readAt` nullable) but
   leaves docs carrying dead keys and makes `readAt` present-but-null, which any
   future `orderBy('readAt')` would then match. Deleting the key keeps "never
   read" and "marked unread" the same stored state, which is what the composed
   view already assumed. Only schema-nullable fields are clearable — today
   `readAt` and `status`.
2. **`DELETE /api/v1/replies/{postId}/read`**, same author-tier guard as the
   POST it reverses (the replier authored the reply, but the *recipient* owns
   read-state). Idempotent.
3. **Web: "Mark unread"** in the row action menu, shown only on a read reply.
   `applyReplyReadToCaches` took an `isRead` parameter rather than growing a
   twin. The two directions are deliberately asymmetric: mark-read is implicit
   and fire-and-forget (no toast — the user didn't ask for it), mark-unread is
   explicit, so it rolls the row back and toasts on failure.

One trap worth remembering: `markUnread` keeps the reply in `useReplyRead`'s
session guard. The reply is usually still selected, and `RepliesTab` re-runs its
mark-on-select effect the moment the optimistic patch produces a new cached
object — without the guard the auto-mark would immediately undo the user's undo.
Pinned by a test.

### Reply deletion — ✅ closed 2026-08-05 as DROPPED (archive-only)

> **✅ CLOSED 2026-08-05 — DROPPED, not deferred (product owner).** "We only want
> to allow for reply archiving for now — you can delete the task to support
> deletion." Both halves sized below are dropped: *soft delete* because it is
> behaviourally identical to Archive (a second name for a shipped feature), and
> *real deletion* because it is a `bbthorson/antiphony` lexicon/API change with no
> current demand. The decision is recorded in the live registry's
> [§ Recorded decisions](../tech-debt.md#recorded-decisions)
> so it isn't rediscovered as debt; the diagnosis below is kept because
> it explains **why a shipped Delete button could never have worked**, which is
> the reusable part.

Raised 2026-07-25 while fixing finding **R6** in `docs/ux-audit-2026-07.md`.
**Flag this for the BFF audit** alongside the read-state gap above.

`apps/web` shipped a Delete action on replies in two places (the row action menu
and the detail-panel header) that **could never have worked**. Both fired
`PATCH /api/v1/replies/{postId}/status` with `{ status: 'deleted' }`, but the
route's request schema is `z.enum(['live', 'archived'])`
(`apps/vox-pop-api/src/adapters/inbound/rest/replies.ts`) — so every attempt was
rejected at validation with a 400. There is an existing BFF test,
`'400s an invalid status without checking ownership'`, that pins exactly this.

The user-visible result: the row vanished optimistically, the request 400'd, the
rollback put it back, and a generic "Failed to update reply status" toast
appeared. Nothing was ever deleted.

**Resolved on the web side by removing the action**, not by adding a confirm
dialog or an undo toast — both would have been guarding a no-op. Archive is the
real triage action: it hides the reply from the default inbox and is reversible.
The client-side status union is now `'live' | 'archived'` end to end
(`use-reply-status.ts`, `reply-cache.ts`, and the `onStatusChange` prop chain).

**What real deletion would need.** Note that `ReplyRecord.status` in
`packages/shared/types/records.ts` still admits `'deleted'` — the schema has
always had room for it; nothing writes it. Two separate decisions:

1. **Soft delete (app tier, cheap).** Widen the status route's enum, and make
   the list/search filters exclude `'deleted'` *including* under `status=all`,
   which would otherwise leak deleted replies into the All view. Worth noting
   the outcome is behaviourally identical to Archive, which is why this wasn't
   done — it would be a second name for an existing feature.
2. **Real deletion (platform tier).** Actually destroying the audio means
   deleting the Antiphony post, which lives in the `bbthorson/antiphony` repo
   and has no app-tier equivalent. If creators need "purge this recording from
   my account" — a plausible ask for spam or abusive voicemail — that's a
   platform lexicon/API change first, and the app-tier UI (with the confirm or
   undo affordance R6 originally asked for) second.

The dead `BulkActionBar.tsx` also carries an `onDelete` prop wired to nothing;
it is unreferenced entirely and tracked separately as dead code in the UX audit.

### apps/web and the BFF disagreed on the trusted-proxy hop count — ✅ closed 2026-08-05

Found during the #5 review (2026-07-16); **fixed 2026-07-21**, one post-deploy
read left to confirm.

`apps/vox-pop-api/src/lib/client-ip.ts` reads the entry **2** hops in from the
right (`TRUSTED_PROXY_HOPS`), because the June 2026 H5 investigation measured the
App Hosting chain as `<client>, <GCLB>, <GFE>` and found a 1-hop read bucketed
every request on the stable GCLB IP. `packages/bff-client/rate-limit.ts` used to take
the **rightmost** entry — the 1-hop read H5 identified as wrong.

**Prod data confirmed the bug (2026-07-21).** The `vox-pop` App Hosting service
logs show `httpRequest.remoteIp` uniformly in the GFE range `192.178.13.x` (14/14
sampled request entries; zero real client IPs, zero `35.219.x`) — byte-for-byte
H5's documented `<GFE-ip 192.178.13.x>` hop. apps/web runs on the same App Hosting
ingress, so the rightmost read *was* returning a Google infra IP and its same-origin
routes (`auth/session`, `atproto/*`) shared **one** bucket per preset — `auth`
(5/min) and `burst` (20/min) effectively global. Low pre-beta volume is why it was
never reported.

**Fix:** ported the BFF's hardened `extractClientIp` into
`packages/bff-client/rate-limit.ts` — take the entry `TRUSTED_PROXY_HOPS` (default 2)
in from the right, plus the IPv4-mapped-IPv6 unwrap, with a `TRUSTED_PROXY_HOPS`
env override so a topology change is a config flip. The two implementations now
mirror each other (comments cross-reference).

**The one thing the `remoteIp` sample couldn't settle** was whether apps/web's XFF
*header* carries 2 entries (`client, GCLB`) or 3 (`client, GCLB, GFE`) — which
decides whether 2 hops lands exactly on the client. The fix shipped a
self-verifying `[rate-limit] xff diagnostic` log (mirroring the BFF's H5 probe) to
answer it. **Answered 2026-08-05: 3 entries, and 2 hops is correct** — see the
Executive summary's XFF entry for the captured chain. Diagnostic downgraded to
`debug`; flipping `TRUSTED_PROXY_HOPS` in `apphosting.web.yaml` remains a config
change with no redeploy if the topology ever moves.

### CRM notes/tags 404'd silently — fixed 2026-07-25

`apps/relationships` (per-viewer CRM notes/tags + identity-merge) was a tier-2
deployable that **was never deployed**, and the dashboard's
`NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` was set in no config — not
`apphosting.web.yaml`, not anywhere. `resolveRelationshipsBase()` therefore fell
through to its same-origin dev fallback, so `PersonDetailPanel`'s
`/people/{uid}/notes` calls landed on apps/web, which has no such route.

The failure was invisible: the GET 404 surfaced as `{ notes: '', tags: [] }` via
React Query's `undefined`, an added tag appeared optimistically and then rolled
back, and the only trace was a `console.error` in the user's browser. Not yet
user-visible only because the Relationships tab is still empty (the `people`
projection has no documents), so the panel was unreachable — it would have
broken on the first real audience reply, i.e. the same event that fills the tab.

**Fixed by folding the four routes into the BFF** under `/api/v1/people/*`,
next to the audience list they annotate. Storage
(`enrichments/people/items/{viewerUid}_{targetUid}`) is unchanged, the
relationships service and its `apphosting.yaml` are deleted, and
`relationshipsApi` / the `.relationships` authenticated wrapper are gone. The
CRM extraction never met the § 5 tier-2 heuristics: no external dependency, no
independent latency budget or scaling profile, four routes.

**Guardrail:** the same-origin fallback now logs an actionable error naming the
missing variable when it engages in a production build. This still applies to
`NEXT_PUBLIC_TELEPHONY_BASE_URL`, which IS set — but that one already cost a
debugging cycle (da723de), and it was the last resolver of this shape.

### #8b — Enhancement rewiring: video + waveform — RESOLVED 2026-07-21

Split out of #8 on 2026-07-20. Covered the `functions/`-hosted enhancements that
are **not** part of the scoring pipeline. **Both halves are now closed:** waveform →
dead-code deletion (done); video → decided app-tier (no code change needed). Kept
here (not archived) for the pipeline documentation below, which the follow-on work
references. **2026-07-21 the two halves diverged:**

**Waveform → NOT a clean delete (re-checked 2026-07-21).** The earlier "just
delete it" call was wrong — it looked only at the display peaks and missed the
duration coupling. The nuance:

- **Display peaks ARE redundant.** Antiphony's hydrated view returns
  `embed.waveform` as a `number[]` (verified 2026-07-21 against the live contract:
  `embed.waveform: [ … ]` + `embed.processing.waveform`), and our own shared schema
  already carries it — `packages/shared/types/audio.ts:65` models
  `waveform: z.array(z.number().int().min(0).max(100))` on the view. For *rendering*,
  the local peaks are dead; anything that needs them (e.g. a future waveform→video
  renderer for Bluesky sharing) can read `embed.waveform` off the composed view.
- **But `computePeaks` is not a pure peaks function.** It returns
  `{ peaks, durationSec }`, and `durationSec` is load-bearing: `triggers/replies.ts:413`
  gates the (paid) Gemini transcription on `durationSec < MIN_TRANSCRIBE_DURATION_SEC`
  before spending the call. It's also imported live by `triggers/prompts.ts:91` and
  `functions/scripts/backfill-ai.ts:27` (and mocked in `triggers.test.ts`).

**The persist-on-our-side pipeline already exists and is live — this is just a
second stage on it.** The "post to Antiphony → it processes async → we get updated
→ we persist on our side" loop is exactly what shipped as #8 (closed 2026-07-21) for
transcription/scoring. The retirement rides that, it does not build anything new:

- **The pattern.** `runReplyEnrichment(postId)` (`apps/vox-pop-api/src/lib/reply-enrichment.ts`)
  is the whole job as a function of a post id: read the post from Antiphony, look at
  `embed.processing.<stage>`, and when `ready`, persist to
  `enrichments/replies/items/{postId}` (our side). It reads `post.embed` already.
- **How it gets triggered today (pull).** Two triggers, one logic: a fire-and-forget
  kick at the create seam (`enqueueReplyEnrichment`, `reply-creation.ts:140`), plus the
  reconciliation **sweep** (`Cloud Scheduler → POST /api/v1/system/enrichment/sweep`,
  `enrichment-sweep.ts`) that re-runs every still-`pending` record. The sweep is the
  *guarantee* — at create time the stage is essentially always `pending` because
  Antiphony returns the id before processing finishes.
- **The webhook is the third trigger, and it's the only missing piece.** Antiphony's
  stage-settled webhook is spec'd (`specs/enrichment-webhooks.md` **in the
  `bbthorson/antiphony` repo**, not here) but built on neither side. When it lands it
  **swaps the trigger, not the logic**: its handler verifies the HMAC, then calls
  `runReplyEnrichment(postId)` — the same function the sweep calls. Two load-bearing
  constraints from the spec, already honored in the code: the webhook is a **latency
  optimization, never a second source of truth** (the handler re-reads the post; it
  must not consume the payload's `status` as data), and it is **not a replacement for
  the sweep** (best-effort delivery — trusting it alone silently drops enrichments).

So retiring `waveformService.ts` = extend `runReplyEnrichment` to also read
`embed.durationMs` + `embed.waveform` (gated on `embed.processing.waveform === 'ready'`)
and persist them into the same enrichment record — then delete the local ffmpeg path.
No new pipeline, no webhook prerequisite. Watch the **unit**: Antiphony is `durationMs`
(ms), the legacy gate constant is `MIN_TRANSCRIBE_DURATION_SEC` (s).

**The old duration-gate does NOT need rewiring — it's already superseded.** In the
`functions/` path, `durationSec` gated *whether to transcribe*. In the live pipeline
that decision belongs to **Antiphony** (it owns the `transcribe` stage and can
`skip` it → `processing.transcribe === 'skipped'`, which `runReplyEnrichment` already
handles). So there is no app-side transcription gate left to preserve; duration
becomes plain persisted metadata, not control flow.

**The `functions/` waveform path is vestigial — CONFIRMED DEAD 2026-07-21, and
that's the real cleanup.** `triggers/replies.ts` / `prompts.ts` fire on
`replies/{replyId}` / `prompts/{promptId}` **Firestore** docs, but nothing writes
those collections anymore. Verified three ways:
- **No live writers (static).** `createReplyOrchestrated` only POSTs to Antiphony;
  neither the BFF nor telephony writes any `prompts/`/`replies/` Firestore doc. The
  last writer — the `inbox_<uid>` voicemail seed — is explicitly removed
  (`system-atproto-signin.ts:166`, `voicemail-routing.ts:14`, `ivr-service.ts:41` all
  document it as dead). Only the dev seed route + manual backfill scripts write these
  collections now.
- **Zero invocations (runtime).** `onReplyCreated`, `transcribeAndScore`,
  `onPromptCreatedTranscription`, `trackNewReplier` logged **zero invocations across
  the full ~30-day Cloud Logging retention window**.
- **Stale data (Firestore).** Newest `replies/` doc is 2026-06-02; newest real
  `prompts/` doc is the 2026-06-15 inbox seed from the now-removed path. All predate
  the greenfield cutover, and the recent ones failed with the ffmpeg *"Could not parse
  audio URL to storage path"* error — the path was already broken before it went
  dormant.

So this is a **dead-code deletion, not a rewire**: delete `triggers/replies.ts` +
`triggers/prompts.ts` + `waveformService.ts` and **undeploy** the corresponding
functions (`onReplyCreated`, `transcribeAndScore`, `onPromptCreatedTranscription`,
`trackNewReplier`, and the reply/prompt `*Updated` handlers on the same dead
collections). There is no live behavior to preserve — the BFF pull pipeline already
enriches new replies. This *is* the bulk of Drift #1; do it there.
(`triggers/organizations.ts` → `onOrgMembershipChanged` is separate — orgs may still
be written — so scope the delete to the reply/prompt triggers.)

**Persisting waveform/duration onto `runReplyEnrichment` → DECIDED SKIP (2026-07-21).**
Once mooted as an optional follow-on ("if we want them queryable app-side"). Audited
2026-07-22 and dropped — three reasons, none of which a future session should
re-litigate without a *concrete* query need:
- **No rendering gap.** `packages/bff-client/antiphony-view-adapter.ts` already maps
  `embed.waveform → waveformPeaks` and `embed.durationMs → duration/audioDurationSec`
  off the Antiphony view, for **both** prompt and reply views (lines ~145/169/194).
  Display is fully served, Antiphony-first.
- **No query consumer.** Nothing in the app-data layer does a `where`/`orderBy` on
  duration or waveform, and the enrichment record doesn't carry the fields. Persisting
  them adds queryability that zero code uses.
- **It fights an explicit pattern.** `reply-enrichment.ts` deliberately does **not**
  persist the transcript locally (see its `NOTE:` at the final `update()` — "copying
  the transcript here would create a second copy that silently goes stale if the stage
  is ever re-run"). Waveform/duration are the identical case: Antiphony-delivered,
  re-runnable stages. Persisting them re-introduces exactly the staleness that note
  avoids.
- **Reopen only** when a real app-side query lands (e.g. "sort replies by length",
  "filter clips > N seconds") — then persist *that* field with a re-read on stage
  re-run, not a blind copy.

**Video → DECIDED 2026-07-21 (product owner): app-tier, permanently. No block.**
Antiphony will **never** produce video — it only ever computes the waveform, and
turning that waveform into a visualization is an **app-tier** concern. There is no
split-service question: video stays in the app tier, which is already where it lives.
- **The current implementation already matches the decision and is wired live.**
  `functions/src/services/videoService.ts` + `callable/generateVideo.ts`
  (`generateSocialVideo`) is app-tier tier-2 code, and unlike the deleted triggers it
  has a real caller path — `apps/web/src/lib/video/generate-video.ts` →
  `use-video-generation.ts`. So it is **not** dead code; it stays.
- **Optional follow-on (implementation, not blocked): render from `embed.waveform`.**
  `videoService` today re-analyzes the raw audio with FFmpeg `showwaves` (`[0:a]`) to
  draw the wave. Since Antiphony now delivers the peaks as `embed.waveform`, the app
  could instead render the visualization from that array — dropping the audio
  re-analysis. Worth it only if we want to shed the FFmpeg audio dependency or keep the
  shared video visually identical to the displayed waveform. Not required, not
  launch-blocking.

With this decided, the "gated on a product owner" tier was empty as of 2026-07-21.
(One new decision landed 2026-07-28 — bulk-export scope; see the live registry's
[§ Data export](../tech-debt.md#data-export--promised-in-the-privacy-policy-doesnt-exist--issue).)

### #4b — New-prompt creation redesign — RESOLVED 2026-07-26

(Was the sole entry under "Deferred by design"; that tier is now empty.)

**The original entry:** Replace the pulsating rectangular card with the same dot-recorder UX the replier
sees on the prompt page (record dot up top, then title + description), so creating
a prompt feels like building the prompt page. Single-button (no two-button reply
split). Then a **third step: distribute** — surface the shareable URL after
creation. That distribute view is wanted in **two** places (post-creation and the
dashboard prompt share action), so build it **once** as a shared component.

**Steps 1–2 landed with the `embed-ui` carve-out.** `CreatePromptForm` renders
`RecordingContent` from `@vox-pop/embed-ui` — the same component family (and the
same `DotMark` / `HairlineRipple` / `CaptureSweep` / `useAudioRecorder` graph)
that backs `ReplyDot` on the public page, single-button, with the detail form
gated behind an explicit accept.

**The #3 `CaptureSweep` occlusion was NOT fixed by that, and is fixed now
(2026-07-26).** This entry carried it as a blocker — "the `DotMark` is only 80px,
exactly the size of the opaque record button covering it" — and the source *looked*
like it had been resolved, because `CreatePromptForm` wrapped the recorder in a
`w-[min(78vw,22rem)]` div. Measured in a real browser, the `DotMark` was still
**84px**: `dotClassName="w-full h-full"` resolved against `RecordingContent`'s own
flank-cluster and `motion.div`, both auto-width, and a percentage against an
auto-sized parent collapses to the *content* size — the 80px button plus its
border. So the 352px wrapper held an 84px dot and both `CaptureSweep` and
`HairlineRipple` painted underneath it, invisible.

Fixed by sizing the dot with **explicit lengths on `dotClassName`**
(`size-[min(78vw,22rem)]` ↔ `size-40`), which is how `PublicPrompt` has always
sized `ReplyDot`. Verified visually: the sweep now renders inside the ring during
capture. **Lesson for the next reuse pass — `w-full` is not a safe way to size any
of the dot components; they own their own `DotMark` behind auto-width wrappers.**

**Step 3 (distribute) landed 2026-07-26.** `SharePromptDialog`
(`features/dashboard/`) is the one share surface — public link (OS share sheet
with clipboard fallback), embed snippet, and a hand-off to `ShareVideoDialog` —
built over the shared URL/snippet helpers in `lib/prompt-share.ts`. Both callers
open it: the header/row share action (`PromptActionMenu`, now just a trigger —
it used to be a dropdown of three disconnected actions) and the post-publish
callout in `PerformanceDetailPanel`. Publishing now routes to
`/?tab=prompts&promptId=<id>&share=1` — the new prompt's own detail pane, leading
with "Share this prompt" — instead of `/dashboard`, which redirected to `/` and
landed on the Replies tab. `share` is one-shot: `PerformanceTab` strips it from
the URL on mount so a refresh doesn't re-suggest sharing.

The callout is **inline, not an auto-opened modal**: on mobile the detail pane is
itself sliding in over the list, and a dialog landing on top of that transition
reads as an interruption.

**Latent bug found and fixed on the same path.** `PerformanceTab` derived its
selection from the prompts *list* alone, so a deep-linked prompt missing from that
read left the pane on "Select a prompt" — even though `useDashboardData` had
already fetched it (`['prompt', id]`, `enabled` precisely when the id isn't in the
list). The request went out and the result was discarded. Pre-existing for any
`?promptId=` deep link; load-bearing now, because a just-created prompt can miss
the list read it races and that's exactly when the pane carries the callout.

Editorial typography (`EditorialDisplay` / `EditorialLede` / `EditorialMeta`) is
reused from `embed-ui` on `/prompts/new`. These are register-agnostic components,
so they resolve to the workspace register — apps/web still never adopts
`.theme-editorial` (`specs/design-system-public.md` § 1).

An in-dot `RECORD` label (echoing the public page's `LISTEN` / `REPLY`) was built
and **removed after looking at it**: those labels disambiguate *two* dots, and this
screen has one whose caption already carries live state. In place it duplicated the
caption at rest, went stale during the recording phase, and sat exactly where
`CaptureSweep` animates. Re-add via `DotMark`'s existing `label` prop if the brand
echo is ever wanted.

---

## Drift #1 — direct Firebase imports in `functions/` outside the adapter layer — closed 2026-08-31, obsolete

[#650](https://github.com/bbthorson/vox-pop/issues/650). **Closed because its
subject was deleted, not because it was fixed** — which is the outcome the
2026-08-06 "don't do this one" recommendation predicted, and the reason this
entry is worth keeping.

**What it was:** direct `firebase-admin` / external-API imports in `functions/`
that should have sat behind outbound adapter interfaces. `functions/` was never
adapter-ized.

**How it emptied out**, in the order it happened:

| Date | What went | Leaving |
|---|---|---|
| 2026-07-21 | The dead half — reply/prompt trigger cluster, `waveformService.ts`, `voiceIsolationService.ts`, `aiService.ts` (1,843 lines, 6 undeployed functions) | ~5 live files |
| 2026-08-06 | `replyEnrichmentDualWrite.ts` → `services/enrichmentStorage.ts`, which takes the Firestore handle as an argument | — |
| 2026-08-14 | The video path deleted rather than adapter-ized: `callable/generateVideo.ts`, `services/videoService.ts`, `enrichmentStorage.ts`, `utils/storage.ts` | The `audioRendition` pair |
| 2026-08-14 | `triggers/organizations.ts` folded into the BFF as `adapters/outbound/firebase/org-membership-sync.ts` — no longer drift, because it landed *in* the adapter layer | The `audioRendition` pair |
| 2026-08-16 | **`functions/` retired entirely** — source tree and deployed function (c48c4dee, #887) | Nothing |

The rendition path survived the retirement as
`apps/vox-pop-api/src/lib/audio-rendition.ts`, but it is a different thing: no
`firebase-admin`, no `child_process`/ffmpeg. It names the URL Antiphony serves an
mp3 from and `HEAD`-probes it. Transcoding moved upstream to Antiphony (#914).

**Verified at close (2026-08-31):** `functions/` does not exist, and there is no
`from 'firebase-admin'` import anywhere under `apps/` or `packages/`. The ban is
ESLint-enforced (`vox-pop/no-firebase-data-access`) and the BFF deploy asserts the
bundle does not contain the package.

> **The lesson is about the deferral, not the debt.** This entry sat open for
> months accumulating careful re-verification passes — five separate narrowings,
> each one correct — for code that was going to be deleted. The 2026-08-06
> recommendation ("don't do this one; these are Cloud Functions, where the
> Firebase SDK *is* the runtime") was right, and the cheapest correct action after
> writing it would have been to close the issue then and keep the recommendation.
> Instead it stayed open "because the entry is cited from the archive" — which was
> never a reason, since closed issues remain linkable. **An entry whose
> recommendation is "don't" is a decision, not a backlog item.**
