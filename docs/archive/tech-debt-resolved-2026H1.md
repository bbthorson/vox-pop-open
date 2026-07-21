---
status: archive
archived: 2026-07-20
---

# Tech Debt — Resolved Items (through 2026-07)

Resolved entries moved out of [`docs/tech-debt.md`](../tech-debt.md) on
2026-07-20, when that registry was cut from ~1,650 lines to a live-items-only
list. **Nothing here is open.** This file exists so the diagnosis narratives
stay findable — several were expensive to produce, and a few record *why the
obvious fix was wrong*, which is worth more than the fix itself.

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
| **Drift #2** | IVR/telephony extracted to `apps/telephony/` | 2026-06-22 |
| **Drift #4** | Response-envelope standardization on `apps/web` routes | 2026-06-22 |
| **Drift #5** | core-api deploying the mirror's root `apphosting.yaml` | 2026-06-22 |
| **Drift #6** | `packages/shared` CJS/ESM zod dual-package crash | 2026-06-23 |
| **Drift #3** | Workspace packages consumed via stale built `dist/` | 2026-07-21 |

Still open, in the live registry: **#8** (scoring pipeline), **#8b** (video +
waveform), **#4b** (prompt-creation redesign), **Drift #1** (`functions/`
adapter layer), **Drift #3** (stale `dist/`, partially resolved).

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
  `dev:stack` runs — see the [Drift #3 entry](#3-workspace-packages-consumed-via-stale-built-dist-no-auto-rebuild--issue).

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
  and `packages/web-api/rate-limit.ts` (both write the same collection).
  Regression tests: `packages/web-api/rate-limit.test.ts`.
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
  2026-07-17.** The [AT Protocol follow-up (3c)](#at-protocol-follow-up-3c--issue)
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
- The product auth/atproto routes (`authorize`, `authorize-login`, `consume-token`, `publish-prompt`, `auth/session` + `ensureSessionCookie`) now build responses via `jsonData` / `jsonError` (`@vox-pop/web-api/route-envelope`), and their callers unwrap the envelope (`api.postData`, `body.data.*`, `body.error.message`).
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
