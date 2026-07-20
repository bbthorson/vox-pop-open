---
status: active
last_validated: 2026-07-19
---

# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update
it when items are resolved or newly discovered.

_Last updated: 2026-07-20 (**#12 resolved** — reply search now carries an honest disabled state behind a one-line revert flag, per the product call; **Drift #3 partially resolved** — a root `build:packages` on `pretypecheck`/`predev:stack` stops stale `dist/` phantom type errors, though the in-flight-dev-server case still wants path-mapping. The [Beta Punch List](#beta-punch-list-2026-07-16) is the active pre-beta priority list; #5 rate-limit bucket collision, #1 share alignment, #4a atproto opt-in removal, #3 recording indicator landed; #7 embeds closed as already-fixed. **#9 + #10 resolved 2026-07-17** — the Replies feed now honors its app-layer filters server-side (shared predicate + fill-loop pagination; Sort control removed pending an Antiphony `order` param), and local dev serves prompt/reply data via a BFF-boundary Antiphony stub; the local-dev config/doc drift (doctor, JDK 21, dev-login port, RSC base, apps/public env) was fixed in the same pass.)_

_2026-07-19: **Antiphony enrichment is live** (product owner) — the external gate
on **#8** is lifted, and the item is restructured below as **two chained
pipelines** rather than one. A **webhook was spec'd in Antiphony**
(`spec/enrichment-webhooks`, proposed 2026-07-19) — but it is **a design doc on
an unmerged branch with no implementation**, and its own spec makes the **pull
path authoritative and the reconciliation sweep permanent**, so **#8's consumer
is not blocked**: build pull-first, and the webhook later swaps the trigger, not
the logic. **#2** narrowed further — both remaining suspects are now
**empirically ruled out**, leaving the origin theory as the only one standing.
**AT Proto 3c settled** — it is profile publishing; the Bluesky-post work is
Phase 4c, which shipped and was deleted, and is now **untracked**._

_2026-07-20: **#8's consumer built pull-first** — `runReplyEnrichment` + Gemini
scorer + the `transcribe: true` opt-in, plus a BFF-side blocker found while
building it (`AudioEmbedViewSchema` didn't model `processing`, and Zod strips
unknown keys, so the BFF was **silently discarding stage state at its own
boundary**). The webhook payload was confirmed against the **published** docs at
`docs.antiphony.dev` — identical to the unmerged spec, so that contract is
settled. **#8 was also split**: it had been two unrelated items under one number,
and the video/waveform half is now **[#8b](#8b)**. **#8 is not closed** — the
reconciliation sweep is unwired, so replies still aren't scored in practice._

> **2026-06-02 finalization pass.** The auth/identity migration is **complete
> end-to-end** (typed `AuthPort` + adapters; all consumers on
> `useAuthState`/`useAuthAdapter`/`useAuthenticatedApi`; legacy
> `FirebaseAuthProvider` + `useAuth()` removed; magic link dropped). Its
> workplan docs were retired and several drift entries below were cleared —
> see [Resolved in this pass](#resolved-in-the-2026-06-02-pass) at the bottom.
>
> **2026-06-02 architecture drift pass.** Items 1–5 from the drift registry
> cleared: `fcm-token-store` moved to the outbound adapter layer; pino logger
> injected into all five `packages/core` services; `as any` casts in three
> test files replaced; `getUserRecordByUid` implemented; PR-F3b stage 5 verified
> complete. See [Resolved in the 2026-06-02 (pass 2)](#resolved-in-the-2026-06-02-pass-2).

---

## Triage tags

Each entry below is tagged so this registry doubles as the minimal GitHub-issue
list — only `[issue]` items are worth tracking outside this doc:

- **`[issue]`** — actionable backlog; a candidate for a tracked issue / the
  `Road to Beta` milestone. There are **3**: Architecture Drift #1, #3, and the
  AT Protocol follow-up (3c profile publishing + publish-status UI).
  (Resolved 2026-06-22: Drift #2 — telephony extraction (#662); Drift #4 —
  apps/web response envelope (#663); Drift #5 — core-api deploy-root (#654);
  CSP hardening on `apps/core-api` (#656). Resolved 2026-06-23: `/api/v1/system/*`
  documented in `docs/system-api.md` (#657).)
- **`[doc-only]`** — a recorded decision, an open design question, or a
  deferral gated on a product trigger ("when billing lands", "first request
  for cross-device merge", "only if latency becomes a measured pain"). Stays
  in this doc; do **not** open an issue until its trigger fires.

---

## Beta Punch List (2026-07-16)

Pre-beta-testing punch list, triaged by effort. **This is the active priority
list** — it sits above the drift items below until beta opens. Items are numbered
as they were triaged, not by priority.

**Status (2026-07-17):** the original batch is done — #5 → #1 → #4a → #6 → #3 all
landed (#7 was already fixed when re-checked). Everything still open was found
*while doing that batch*, and the two that matter were found in the last session:

| Next | Item | Why it's next |
| :--- | :--- | :--- |
| ~~1st~~ | ~~**#9** — Replies tab's filters silently dead~~ | ✅ **Resolved 2026-07-17** — the BFF feed now honors `promptId`/`status`/`readStatus`/date with a shared predicate + fill-loop pagination; archived replies no longer leak into the live inbox. See the [Landed](#-landed-2026-07-17) note. |
| ~~2nd~~ | ~~**#10** — no local end-to-end path~~ | ✅ **Resolved 2026-07-17** — BFF-boundary Antiphony stub; see the [Landed](#-landed-2026-07-17) note. |
| ~~also now~~ | ~~**#12** — reply search matches nothing~~ | ✅ **Resolved 2026-07-18** — product call was the honest disabled state; shipped behind a one-line revert flag. See the [Landed](#-landed-2026-07-18) note. |
| **1st** | **#8** — reply AI scoring pipeline | 🚧 **In progress 2026-07-20 — pull-first consumer built, sweep not wired.** _(Scope narrowed the same day: the video/waveform half split out to **#8b**.)_ `runReplyEnrichment` + Gemini scorer + the `transcribe: true` opt-in are in; found and fixed a BFF-side blocker (the embed view silently dropped `processing`). **Remaining: the reconciliation sweep** (needs a scheduling-infra decision — no `onSchedule`/Cloud Tasks precedent in this repo), `GEMINI_API_KEY` in the BFF env, and a `PATCH` backfill for pre-existing replies. Until the sweep lands the create seam sees `pending` almost every time, so **replies still aren't being scored in practice**. |
| then | **#2** (origin theory is the [last suspect standing](#open--needs-diagnosis-before-it-can-be-sized) — one console line closes it) / XFF diagnosis, **#4b** (redesign, deliberately deferred) | |

**The pattern worth noticing:** #9 and #12 are both *correct code with absent or
dropped data* — a filter predicate that never receives its params, a search
predicate that never receives its input. Neither is a logic bug and no unit test
would have caught either. Both shipped through the same gap (#10: nobody can run
the thing). That is the actual beta risk here, not code quality.

#9 and #10 point at each other: #9 is the kind of bug that ships precisely
because #10 means nobody can see the tab run locally. Fixing #10 first would make
#9 verifiable — but #9 is user-visible now, and #10 is a decision that may not be
same-day. **Recommended: #9 first, on tests + code reading; #10 immediately after.**

### ✅ Landed 2026-07-18

- **#12 — Reply search disabled with an honest reason.** Product call taken;
  `PanelSearchInput` grew `disabled`/`disabledReason`, `ReplyFeedPanel` gates it
  on `SEARCH_DISABLED_PENDING_TRANSCRIPTS`. Search wiring left intact — flipping
  the flag re-enables it. Full detail on the [#12 entry](#open--significant-found-2026-07-17).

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

### Open — needs diagnosis before it can be sized

- **apps/web and the BFF disagree on the trusted-proxy hop count.** Found during
  the #5 Gemini review (2026-07-16); **not fixed**, needs production data.
  `apps/vox-pop-api/src/lib/client-ip.ts` reads the entry **2** hops in from the
  right (`TRUSTED_PROXY_HOPS`), because the June 2026 H5 investigation measured
  the App Hosting chain as `<client>, <GCLB>, <GFE>` and found that a 1-hop read
  bucketed every request on the stable GCLB IP.
  `packages/web-api/rate-limit.ts` still takes the **rightmost** entry — the
  1-hop read H5 identified as wrong. If apps/web sits behind that same topology,
  its same-origin routes (`auth/session`, `atproto/*`, `csp-report`) all share
  **one** bucket keyed on a Google infra IP, which would make `auth` (5/min)
  effectively global. That should be loudly broken, and hasn't been reported —
  so either these routes see a different chain, or the impact is masked by low
  volume. **Resolve by reading real XFF chains for these routes** (the
  rate-limiter's `xff diagnostic` log line is the detector), then either port
  the hop logic or document why apps/web legitimately differs. Do not "fix" it
  blind: changing the offset changes bucketing for auth routes.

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

### Open — significant, deliberately deferred

- **#4b — New-prompt creation redesign.** Replace the pulsating rectangular card
  with the same dot-recorder UX the replier sees on the prompt page (record dot
  up top, then title + description), so creating a prompt feels like building
  the prompt page. Single-button (no two-button reply split). Then a **third
  step: distribute** — surface the shareable URL after creation. That distribute
  view is wanted in **two** places (post-creation and the dashboard prompt share
  action), so build it **once** as a shared component. Sized as a real redesign;
  do not squeeze it into a punch-list session.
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
- **#8 — Reply AI scoring pipeline** (sentiment / energy / engagement /
  `aiSummary`). **In progress** — see the 2026-07-20 status block below for what
  is built and the three concrete steps left.

  > **✂️ Split 2026-07-20.** This entry was *"#8 — Enhancements need rewiring"*
  > and covered **two unrelated pieces of work** under one number: the reply
  > scoring pipeline, and rewiring the video/waveform enhancements in
  > `functions/`. That conflation is most of why the item read as vague and
  > un-startable for months — one half was a finishable engineering task, the
  > other was blocked on a product decision nobody had made, and bundling them
  > meant the finishable half inherited the blocked half's "not ready to start".
  >
  > **#8 is now the scoring pipeline only.** The enhancement rewiring moved to
  > **[#8b](#8b)** — including the Architecture Drift #1 coupling, which belongs
  > with the `functions/` files, not with this. The number stayed on this half
  > deliberately: every cross-reference to "#8" in this doc (#12's transcript
  > dependency, the two-pipeline note, the schema-distribution note) already
  > means the enrichment pipeline, so renumbering *this* half would have
  > invalidated them all.
  >
  > **Why `#8b` and not the next free integer:** there isn't one that's safe.
  > This doc runs two numbering series — the tech-debt items (#1–#12) and the
  > punch list — and the punch list already uses #13/#14/#15, so a bare "#13"
  > would be ambiguous on sight. It has been bitten by exactly this before (see
  > the #8→#9 collision note in the punch-list section). The `#4a`/`#4b`
  > suffix idiom already in use here sidesteps both series and encodes the
  > provenance for free. Only the split-off half is suffixed: renaming this one
  > to `#8a` would have broken the cross-references it was kept for.

  > **Sharpened 2026-07-17 — this is bigger than "rewiring", and it is
  > beta-facing.** The reply-enrichment **producer is a no-op**:
  > `apps/vox-pop-api/src/lib/enrichment-queue.ts::enqueueReplyEnrichment` only
  > logs "would enqueue" (an F4 seam, deliberately stubbed), and the old consumer
  > `functions/src/triggers/replies.ts::transcribeAndScore` is **dead on arrival**
  > for Antiphony-backed replies — it fires on `replies/{id}` in this project's
  > Firestore, which no longer receives writes. So **nothing produces sentiment /
  > energy / engagement / aiSummary for any reply created since F3.**
  >
  > Consequence worth naming: the sentiment breakdown on the Performance tab and
  > the empty state #6 just shipped — *"No sentiment data yet. Replies are scored
  > when AI enrichment completes"* — describe a completion that **can never
  > happen**. The UI is honest about the mechanism and wrong about the outcome.
  > Same for `ReplyDetailPanel`'s AI cluster.
  >
  > **The read path is fine** — do not confuse the two. `composeRepliesForView`
  > reads `enrichments/replies/items/{postId}` and lifts the whole cluster
  > correctly; `status`/`readAt`/`notes` are **user-written** through the BFF
  > (`replyAppEnrichmentService.update` via `PATCH /replies/:id/status`,
  > `/read`, `/notes`) and work today. **This is why #9 is unblocked**: the feed
  > filters on `promptId`/dates (Antiphony-native) and `status`/`readStatus`
  > (user-written) — none of them touch the stubbed AI producer.
  >
  > One thing to check when this is picked up: `/replies/search` matches on
  > `transcription`, which is **Antiphony-first** (`embed.transcript`, with the
  > enrichment record only a fallback). If Antiphony transcription is enabled,
  > search survives the stub; if it isn't, search matches nothing and that is a
  > second silent-empty surface. Verify against a real Antiphony response before
  > sizing.
  >
  > **Trigger decision — SETTLED 2026-07-17 (product owner):** enrichment runs
  > **when the BFF receives the post id back from Antiphony after upload**. That
  > seam already exists and is already in exactly that place —
  > `reply-creation.ts:131` calls `enqueueReplyEnrichment({ postId, parentUri,
  > authorId })` immediately after `POST /api/v1/posts` returns. So the first of
  > the stub's two open decisions is **closed, and the wiring for it is done**;
  > what's missing is only the consumer body. This item is smaller than it reads.
  >
  > **But the trigger instant is earlier than the data.** Two findings, from
  > checking that timing against the live spec (2026-07-17):
  >
  > 1. **The BFF never opts into Antiphony transcription** — `POST /api/v1/posts`
  >    accepts `processing: { transcribe?: boolean, denoise?: boolean }` and the
  >    BFF sends no `processing` key at all (`reply-creation.ts:108`; grep for
  >    `processing` across `apps/vox-pop-api/src` returns only idempotency hits).
  >
  >    **Decision (product owner, 2026-07-17): ask Antiphony for the transcript.**
  >    Send `processing: { transcribe: true }`. Antiphony's transcript is the
  >    preferred source; re-transcribing ourselves stays available as a fallback
  >    but is **not** the plan. This matches the Antiphony-first precedence
  >    `composed-reply-view.ts` already implements.
  >
  >    **Also per the product owner: Antiphony's transcription service has not
  >    launched yet** (it will). So the flag is inert today and this cannot be
  >    verified end-to-end until it ships — see the search consequence below.
  > 2. **At `postId`-receipt the transcript is `pending`, never `ready`.** So a
  >    consumer that fires at the seam has nothing to read yet, and Antiphony has
  >    **no webhook/callback** (its whole surface is `/audio`, `/audio/upload`,
  >    `/posts`, `/posts/{id}`, `/posts/{id}/replies`). "Run on post id" therefore
  >    needs a wait strategy: poll `GET /posts/{postId}` until
  >    `embed.processing.transcribe === 'ready'` (with a failed/skipped bailout),
  >    or ask the Antiphony repo for a callback.
  >
  > **Which of those two you pick decides the second open question.** If we opt
  > into Antiphony transcription and consume `embed.transcript`, the consumer
  > never touches audio bytes and the "audio storage + signing ownership" question
  > (`specs/archive/stream4-forward-plan.md`) **doesn't gate this at all** — Gemini
  > scores text, and the enrichment is a text-in/text-out job. Only if we
  > transcribe ourselves does that question bind. **Resolve the transcription
  > question first; it may unblock this item entirely.**
  >
  > Size it against beta rather than leaving it implicit: shipping a scoring UI
  > that never scores is worse than shipping no scoring UI.

  > ---
  >
  > ## ✅ Unblocked 2026-07-19 — Antiphony enrichment is LIVE
  >
  > **The external gate is lifted** (product owner, 2026-07-19). Existing posts
  > have **not** been through it, so today's corpus is still unenriched.
  >
  > ### This is TWO pipelines, not one — keep them separate
  >
  > Conflating them is what made this item read as vague "rewiring". They chain:
  > the first produces the second's only input.
  >
  > | | **Antiphony enrichment** | **Vox Pop enrichment** |
  > |---|---|---|
  > | In → out | audio → transcript / waveform / denoise / trim | transcript → sentiment, energy, engagement, `aiSummary` |
  > | Owner | Antiphony platform (separate repo) | this repo — `enqueueReplyEnrichment` |
  > | Trigger | `POST /posts` with `processing` (new) **or** `PATCH` (existing) | fires once a transcript exists |
  > | Status | **live 2026-07-19** | **still the no-op stub** (`enrichment-queue.ts:37`) |
  >
  > Vox Pop enrichment is text-in/text-out (Gemini scores a transcript), so it
  > never touches audio bytes — which is why the "audio storage + signing
  > ownership" question does **not** gate this item. That conditional in the
  > 2026-07-17 note is now resolved in the not-gating direction.
  >
  > ### `PATCH /api/v1/posts/{postId}` — the backfill lever
  >
  > Verified against the live spec (`api.antiphony.dev/openapi.json`, 2026-07-19):
  >
  > ```
  > PATCH /api/v1/posts/{postId}
  > body: { processing: { transcribe?, denoise?, trim?, waveform?, reprocess? } }   // `processing` required
  > 200 → re-hydrated post view
  > ```
  >
  > **`reprocess: true` means the backfill needs no re-upload and no migration
  > script over audio** — PATCH existing post ids in place. That reduces "none of
  > the current posts have gone through it" from an architectural question to a
  > batch job.
  >
  > **Correction to the 2026-07-17 note above:** it records the options as
  > `{ transcribe?, denoise? }`. The live surface has **five** flags. Two are new
  > information:
  >
  > - **`waveform`** — we compute waveforms ourselves in
  >   `functions/src/services/waveformService.ts` (141 lines), which sits on
  >   **Architecture Drift #1** awaiting adapter-ization. If Antiphony does this
  >   now, that file may be **deletable rather than refactorable**. Resolving
  >   drift by deletion beats resolving it by abstraction — check before doing
  >   the Drift #1 work on it.
  > - **`trim`** — no local equivalent; new capability.
  >
  > **`PATCH` is fire-and-poll, not fire-and-read.** Its 200 returns a re-hydrated
  > view, which reads as though it might carry the transcript. It won't, for the
  > same reason the create path doesn't — at PATCH-receipt `transcribe` is
  > `pending`.
  >
  > ### Still true: the BFF opts into nothing
  >
  > The 2026-07-17 decision to send `processing: { transcribe: true }` on create
  > was **settled but never implemented**. Re-verified 2026-07-19: grepping
  > `apps/vox-pop-api/src` for `processing` returns one unrelated comment and
  > **zero sends**. That one-line opt-in is a prerequisite for every *new* reply;
  > `PATCH` covers the existing ones.
  >
  > ### 🔨 Webhook — spec'd in Antiphony, NOT yet built (read against source 2026-07-19)
  >
  > **Status corrected.** Read directly from the `bbthorson/antiphony` checkout
  > (`~/Code/antiphony`, branch `spec/enrichment-webhooks`, commit `4fe0fe2`
  > *"spec(processing): enrichment stage-settled webhooks"*): what exists is
  > **`specs/enrichment-webhooks.md`, a 174-line design doc marked `Status:
  > proposed 2026-07-19`** — on an unmerged branch, with an "Implementation
  > sketch (for the follow-up PR)" at the end. There is **no implementation**:
  > grepping the repo for `X-Antiphony-Signature` / `webhookUrl` /
  > `ANTIPHONY_APP_WEBHOOK` returns **zero hits**. Nothing is deployed.
  >
  > **⚠️ There will be no deploy signal to wait for.** The spec states the
  > webhook is *"Not a public API surface … no OpenAPI change, same as the
  > `/system/*` plumbing."* Confirmed: `api.antiphony.dev/openapi.json` (v0.4.0,
  > fetched 2026-07-19) lists only the five `/posts` + `/audio` paths. **Polling
  > the OpenAPI spec will never tell you the webhook shipped** — the only signal
  > is the Antiphony repo itself.
  >
  > **Correction — payload types will NOT ship via `@antiphony/shared`.** The
  > previous note said to take them from the package. The spec's step 6 says the
  > opposite: *"Versions — none. Internal outbound integration; no contract or
  > exported-type change."* (`@antiphony/shared` is still 0.4.0, published
  > 2026-07-11, pre-dating the spec.) The consumer **must** define the payload
  > shape locally. It is five fields:
  >
  > ```ts
  > type StageSettledEvent = {
  >   originAppId: string;                                  // tenant; ours is voxpop
  >   postId: string;
  >   stage: 'denoise' | 'trim' | 'transcribe' | 'waveform';
  >   status: 'ready' | 'failed' | 'skipped';                // terminal only; never `pending`
  >   occurredAt: string;                                    // ISO; ordering + replay detection
  > };
  > ```
  >
  > Auth is **HMAC-SHA256 over the raw body**, `X-Antiphony-Signature:
  > sha256=<hex>`, keyed by a per-tenant secret — *not* a bearer token. The
  > receiver recomputes and constant-time-compares, and must reject skewed
  > `occurredAt` to blunt replay. Note this means the BFF needs a **raw-body**
  > route (Hono's JSON parsing discards the exact bytes the signature covers).
  >
  > #### ✅ The consumer is NOT blocked — this reverses the previous guidance
  >
  > The prior note said *"blocked on that deploy; don't build a poller, it would
  > be thrown away."* **Antiphony's own spec contradicts that**, in a section
  > titled *"The webhook is an accelerator, not a source of truth"*:
  >
  > > *"The authoritative record of enrichment state is the post's `processing`
  > > map in Firestore, readable via the view. The webhook is a latency
  > > optimization over that pull state — never a second source of truth … The
  > > BFF must therefore still be able to reconcile from the view."*
  >
  > Delivery is explicitly **best-effort** — bounded timeout, a couple of
  > retries, then *"logged and swallowed"*, with no queue and no dead-letter. And
  > the spec's *"What this is NOT"* names the sweep as a permanent peer, not a
  > casualty: *"Not a replacement for the reconciliation sweep … They cover
  > different failures; both are wanted."*
  >
  > **So the pull path is permanent by design, and building it is not throwaway
  > work.** Build the consumer **pull-first** — read `embed.processing.transcribe`
  > from the post view, driven by a `pending` marker + scheduled sweep. When the
  > webhook eventually ships it **swaps the trigger, not the logic**: the handler
  > verifies the HMAC and calls the same code the sweep calls. That is a
  > cheap seam to leave, and it means #8 can start now.
  >
  > The one thing genuinely worth waiting for is *tuning* — don't tighten the
  > sweep interval to compensate for absent push latency, since the webhook will
  > relieve it.
  >
  > > **⚠️ Build the reconciliation sweep regardless — it is now doubly
  > > required.** It was already required because deliveries get dropped
  > > (receiver down mid-deploy, a 500 on our side, retry budget exhausted); the
  > > spec confirms a specific window where a stage settles, fires, then dies
  > > before releasing its lease — redelivery *won't re-settle it*, so that
  > > stage's webhook is **"more likely lost than duplicated."** If push were the
  > > only trigger, each drop is a reply **permanently stuck in pending** with
  > > nothing to notice it — precisely the failure class this codebase keeps
  > > shipping (#9 and #12 were both *correct code with absent data and no
  > > error*). The webhook delivers latency; the sweep delivers the guarantee.
  >
  > #### Dedupe rule — "latest wins", NOT "ignore if seen"
  >
  > Easy to get backwards, and the spec is explicit. Delivery is
  > **at-least-once**, but a repeated `(postId, stage)` is not always a
  > duplicate: when a byte-mutating stage re-runs, the derived stages legitimately
  > go `ready → pending → ready`, and that second `ready` describes a **new,
  > recomputed artifact**. Suppressing it as "already seen" would pin the
  > enrichment to a stale transcript. Key on `(postId, stage)` and **take the
  > latest**, using `occurredAt` as the tiebreaker.
  >
  > **The payload deliberately carries no artifact** (no transcript text, no
  > peaks, no URL) — the status tells the BFF whether the artifact is worth
  > fetching, and the hydrated `GET` is where it fetches it. So a
  > `waveform: skipped` needs no GET at all; a `transcribe: ready` invites one.
  >
  > ### Decide before writing the enrichment record
  >
  > `embed.transcript` carries **both** `text` and a `segments[]` array with
  > `startMs`/`endMs`. Scoring `text` is the beta-sized choice; `segments` would
  > allow time-ranged sentiment. Pick now — it is cheaper than re-shaping the
  > enrichment record later. Poll/verify target either way:
  > `embed.processing.transcribe`, enum `pending | ready | failed | skipped`.
  >
  > ### 🚧 IN PROGRESS 2026-07-20 — pull-first consumer built
  >
  > Built on branch `docs/tech-debt-antiphony-enrichment-live`, following the
  > pull-first guidance above. **The scoring pipeline now exists end to end**;
  > what remains is the trigger that catches stragglers.
  >
  > The webhook payload was cross-checked against the **published** docs
  > (`docs.antiphony.dev/build-your-own/overview/`, 2026-07-20). They match the
  > unmerged spec exactly — same five fields, same `X-Antiphony-Signature:
  > sha256=<hex>` HMAC, same "accelerator, not a source of truth" framing, same
  > latest-wins dedupe. **The payload contract above is confirmed, not
  > provisional.** Still no implementation and still no deploy.
  >
  > **A blocker in OUR code, found while building:** `AudioEmbedViewSchema`
  > didn't model `processing` at all. Zod strips unknown keys, so the BFF was
  > **silently discarding stage state at its own boundary** — nothing downstream
  > could tell "transcript not requested" from "still pending". The pull path was
  > unbuildable until this was fixed, and no amount of Antiphony-side progress
  > would have revealed it. Fixed in `packages/shared/types/audio.ts`
  > (`ProcessingStateSchema`).
  >
  > | | |
  > |---|---|
  > | `packages/shared/types/audio.ts` | `processing` on the embed view (the fix above) |
  > | `reply-creation.ts` | **sends `processing: { transcribe: true }`** — the 2026-07-17 decision, finally implemented |
  > | `lib/reply-enrichment.ts` (new) | `runReplyEnrichment(postId)` — the whole job, as a function of a post id |
  > | `lib/reply-scorer.ts` (new) | Gemini text→scores, injection hardening ported from `functions/src/services/aiService.ts` |
  > | `enrichment-queue.ts` | no longer a no-op: marks `aiStatus: 'pending'`, takes one optimistic shot |
  >
  > 13 new tests; full BFF suite 496 green, typecheck + lint clean.
  >
  > **Decisions taken while building** (the "decide before writing" question
  > above, now answered):
  > - **Scored `text`, not `segments`** — the beta-sized choice, as suggested.
  > - **Transcription is NOT copied into the enrichment record.** `transcription`
  >   there stays the fallback slot for when Antiphony transcription is off;
  >   `composeReplyViews` reads Antiphony-first, so a copy would be a second
  >   source that goes stale the moment a stage re-runs.
  > - **Scoring lives in the BFF, not `functions/`.** It is text-in/text-out, so
  >   it never touches audio bytes — the "audio storage + signing ownership"
  >   question stays un-gating, as predicted.
  > - **`enrichAudio` in `functions/` was deliberately NOT ported.** It bundles
  >   transcription *and* scoring against audio; reusing it would pay for
  >   transcription twice and produce two divergent transcripts per recording.
  > - **Failure posture: transient errors never write a terminal status.** A
  >   Gemini outage leaves the record `pending` for the sweep to retry. Only
  >   Antiphony's own `failed`/`skipped` writes a dead end.
  >
  > #### ⛔ What is NOT done — the sweep, and it is the guarantee
  >
  > `runReplyEnrichment` is trigger-agnostic and idempotent, but **the only
  > trigger wired today is the create seam**, which will observe `pending`
  > essentially every time (the post id comes back long before transcription
  > finishes). **So in practice almost nothing gets scored yet.** The optimistic
  > attempt is a cheap win for short replies, not a mechanism.
  >
  > This is the doubly-required sweep from the warning above, and it needs an
  > **infra decision that has no precedent in this repo**: there are zero
  > `onSchedule` functions and zero Cloud Tasks usage anywhere. Options are a
  > scheduled Cloud Function, Cloud Scheduler → an authenticated BFF
  > `/system/*` route, or Cloud Tasks. The query target already exists —
  > `enrichments/replies/items` where `aiStatus == 'pending'` — because
  > `enqueueReplyEnrichment` now writes that marker. **Don't tighten the interval
  > to compensate for absent push latency** (per the tuning note above).
  >
  > Also still open, both small:
  > - **`GEMINI_API_KEY` is not in the BFF environment.** `scoringConfigured()`
  >   gates on it and leaves records untouched at `pending` when absent — so
  >   enabling the key later lets the sweep pick them up rather than finding them
  >   wrongly marked terminal. Needs the Secret Manager / `apphosting.yaml` wiring
  >   that `functions/` already has.
  > - **Backfill.** Every pre-existing reply returns `unavailable /
  >   not-requested` — it never opted in. `PATCH /api/v1/posts/{id}` with
  >   `{ processing: { transcribe: true } }` fixes each one in place (no
  >   re-upload); note `callAntiphonyJson` is `'GET' | 'POST'` today and needs
  >   `PATCH` added.
  >
  > ### Knock-on: #12 becomes reversible
  >
  > Once transcripts land, `/replies/search` has a real corpus and #12's
  > `SEARCH_DISABLED_PENDING_TRANSCRIPTS` flag can be flipped to `false` — the
  > wiring was deliberately left intact for exactly this. **Sequence it after a
  > backfill**, though: flipping it while only post-cutover replies have
  > transcripts brings back a quieter version of the original bug, where search
  > silently can't see older replies.

- <a id="8b"></a>**#8b — Enhancement rewiring: video + waveform.** Split out of
  #8 on 2026-07-20 (see that entry for why). Covers the two `functions/`-hosted
  enhancements that are **not** part of the scoring pipeline:
  `functions/src/services/videoService.ts`, `functions/src/callable/
  generateVideo.ts`, and `functions/src/services/waveformService.ts`.

  **Blocked on a product/architecture decision, not on engineering.** Whether
  video becomes a split service with Antiphony has not been decided — so this
  item is *not ready to start*, and that was always true of this half. Nothing
  in the 2026-07-19/20 Antiphony work changes it: enrichment going live and the
  webhook spec both concern the audio→transcript path, which video doesn't use.

  **Resolve together with Architecture Drift #1**, which covers adapter-layer
  drift in the same files. Doing them separately means touching `videoService.ts`
  twice. This coupling is the main reason the item is worth keeping numbered
  rather than folding into Drift #1 outright — the product decision has to land
  first, and Drift #1 shouldn't wait on it for the *other* files it covers.

  > **New information 2026-07-19 — `waveform` may be a deletion, not a
  > refactor.** Antiphony's `POST`/`PATCH /api/v1/posts` now accept a `waveform`
  > processing flag, and the hydrated view carries
  > `embed.waveform` + `embed.processing.waveform`. We compute waveforms
  > ourselves in `waveformService.ts` (141 lines), which is sitting on Drift #1
  > awaiting adapter-ization. **If Antiphony's stage is equivalent, that file is
  > deletable rather than refactorable** — resolving drift by deletion beats
  > resolving it by abstraction. Check this *before* doing any Drift #1 work on
  > that file; the BFF already models `processing.waveform` as of 2026-07-20, so
  > the comparison is cheap to run.
  >
  > Note the same question does **not** apply to `videoService.ts` — Antiphony
  > has no video surface, so that one is a genuine build-or-split decision.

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

## Architecture Drift (Code ≠ Theory)

Code that deviates from the documented hexagonal architecture.

### 1. Direct Firebase imports in `functions/` outside the adapter layer (blocked) — `[issue]`

**Scope (narrowed 2026-06-22):** this is now **`functions/`-only**. The architecturally load-bearing layers are clean and stay clean: `packages/core` is Firebase-free (ESLint-banned; the only `firebase` mentions there are comments explaining *why*), and core-api keeps all Firebase wiring in `adapters/outbound/firebase/`. The IVR/Twilio path that used to be in this list is gone — it moved to `apps/telephony/` (see Drift #2 below).

**Files (still drifted, verified 2026-06-22):** `functions/src/utils/storage.ts`, `functions/src/triggers/*` (`organizations.ts`, `prompts.ts`, `replies.ts`), `functions/src/services/*` (`waveformService.ts`, `aiService.ts`, `voiceIsolationService.ts`, `replyEnrichmentDualWrite.ts`, `videoService.ts`), `functions/src/callable/generateVideo.ts`. (`functions/src/admin.ts` is the legitimate Admin SDK init — expected, not drift.)

**Drift:** these hold direct Firebase imports / external-API coupling that should sit behind outbound adapter interfaces. **Blocked** on Task D (service-to-service DI); `functions/` was never adapter-ized. Lowest priority of the open drift items — it's a closed-source tier-2 surface, not on the open-core boundary.

> **⚠️ Check for deletion before refactoring (2026-07-19).** Antiphony's
> `PATCH /api/v1/posts/{postId}` now accepts a **`waveform`** processing flag, so
> `functions/src/services/waveformService.ts` (141 lines, on the file list above)
> may be **redundant rather than drifted** — the platform can produce
> `embed.waveform` itself. Same question applies to any local denoise/trim path.
> Resolving drift by deletion beats resolving it by abstraction; confirm what
> Antiphony actually emits before spending adapter work on these files. See the
> [#8 two-pipeline note](#-unblocked-2026-07-19--antiphony-enrichment-is-live).

**Tracked in:** `specs/decoupling-migration.md` "Not yet ported" section.

---

### 2. IVR / telephony extracted to `apps/telephony/` — ✅ resolved (2026-06-22)

**Was:** IVR code lived in `functions/src/ivr/*`; the tier-2 data-separation model called for it to become its own deployable.

**Done:** `functions/src/ivr/` is gone (zero `ivr`/`Twilio` references remain in `functions/`). `apps/telephony/` is now a full hexagonal Hono deployable carrying the telephony surface — `adapters/inbound/rest/` (`webhooks-sip`, `call-forwarding`, `phone-lookup`), `lib/` (`ivr-service`, `twilio` adapter, `sms`, `lookup`, `forwarding`, `core-api-client`, `carrier-codes`), and its own `middleware/`, `app.ts`, `apphosting.yaml`, tests. It's in the npm workspaces (`apps/*`).

**Remaining (ops, not drift):** `apps/telephony` exists in code but does **not** yet have its own deployed App Hosting backend — `apphosting:list` shows only `vox-pop`, `vox-pop-prompts`, `vox-pop-core-api`. Provisioning the live backend is a deferred operational step, tracked here so it isn't lost; it's not architecture drift.

---

### 3. Workspace packages consumed via stale built `dist/` (no auto-rebuild) — `[issue]`

**Drift:** `@vox-pop/shared`, `@vox-pop/core`, `@vox-pop/embed-ui`, `@vox-pop/design-tokens` are consumed by downstream workspaces through their **built `dist/`** (their `main`/`types` point at `dist/`), and those `dist/` dirs are gitignored. There is no root `prebuild`/watch wiring, so editing a package's source does **not** update what downstream typechecks/dev see until that package is rebuilt manually (`npm run build -w @vox-pop/<pkg>`).

**Symptoms seen:** a phantom local typecheck error (`onError` missing on `ReplyDotProps`) from a stale `embed-ui/dist` after `onError` was added to source; the Node-25 `tsx` `shared/errors` runtime failure has the same root (resolution landing on a stale/CJS `dist`). CI is unaffected (it builds packages fresh), so these only bite local dev.

**Fix options:** a root `predev`/`pretypecheck` that builds the packages, TS project references / path-mapping to source, or `tsc -b --watch` on the packages during dev. Low urgency; cheap once chosen. A worked-out path-mapping proposal lives at [`specs/drafts/dx-tsconfig-path-mapping.md`](../specs/drafts/dx-tsconfig-path-mapping.md).

> **⚠️ Partially resolved 2026-07-18 — the cheap half is in; the drift is not
> closed.** Root `package.json` gained `build:packages` (design-tokens → shared →
> ui → embed-ui → hosted, in dependency order), hooked as **`pretypecheck`** and
> **`predev:stack`**. So `npm run typecheck` and `npm run dev:stack` can no
> longer read a stale `dist/`. Cost is ~7.5s on those two commands; CI is
> unaffected (it already built fresh).
>
> **Verified in both directions**, not assumed: a probe export added to
> `packages/design-tokens/src` and consumed from `apps/web` typechecks clean
> through the hook, and reproduces exactly the documented phantom
> `error TS2305: Module '"@vox-pop/design-tokens"' has no exported member` when
> the `dist` is made stale again. Probe reverted.
>
> Also fixed in the same pass: **`packages/hosted/dist/` was never gitignored**
> (every other package's was). Harmless while nobody built it locally — but
> `build:packages` builds it every time, so it would have started showing up as
> untracked in everyone's `git status`. Added; the stale `packages/core/dist/`
> entry (package deleted in Stream 4 E2) was dropped alongside it.
>
> **Still open — why this is "partially":** the hook fixes *batch* commands only.
> Editing a package's source **while `dev:stack` is already running** still
> serves the old `dist` until you restart, because nothing watches. The real fix
> is still path-mapping to source (`specs/drafts/dx-tsconfig-path-mapping.md`) or
> `tsc -b --watch`. This just removes the sharpest edge — the phantom typecheck
> error that costs you twenty minutes before you think to rebuild.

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

---

## Deferred Migrations

### People enrichment split — `[doc-only]`

**Spec:** `specs/people-enrichment-split.md`

Design is complete. Implementation deliberately deferred until `apps/relationships/` is on the near-term roadmap.

**Trigger:** First request for cross-device person-identity merging or "mark @bob and +1234 as the same person."

---

### Mobile CRM/`people` + phone-OTP sharing — superseded by the rebuild — `[doc-only]`

The Expo app (`apps/mobile`) was **removed 2026-06**, so the two entries formerly
here no longer point at code that exists: the stubbed `people` service
(`getPeopleList` / `getPersonReplies` / `getPersonNotes` / `updatePersonNotes`,
all no-ops) and the phone-OTP flow not being shared with mobile. Both are
**subsumed by the greenfield rebuild** ([`specs/future/mobile-app.md`](../specs/future/mobile-app.md)
§ 3, § 5, § 7): it owns contacts/CRM via an op-sqlite local mirror synced against
`apps/relationships/` (`PersonEnrichmentRecord`), and designs auth fresh rather
than sharing web components. One carry-over worth remembering when the rebuild
starts: lift the pure `formatPhone` / `formatPhoneDisplay` helpers
(`apps/web/src/lib/phone-format.ts`) into a `packages/*` module so web and a
future native client can share them — the only realistically shareable auth piece.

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

### AT Proto: profile `rssFeedUrl` not yet wired for publishing — `[doc-only]`

Was a `TODO(profile-rssfeed)` in the deleted `packages/core/services/atproto-lexicon.ts`;
the code is gone but the **data-model consideration survives** for the from-scratch
3c profile-publishing build: `rssFeedUrl` lives on `OrganizationRecord`, not
`UserRecord`, so whatever orchestrator publishes the profile must load the user's
primary org and merge the feed URL before writing the record. Tracked here so 3c
doesn't rediscover it.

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

## Deferred Features

### AT Protocol follow-up (3c) — `[issue]`

> **✅ Re-derived 2026-07-17 (accuracy pass — punch-list #13).** Every piece of
> prompt-publishing scaffolding this section used to describe is **gone from the
> tree**: the `/api/v1/atproto/publish-prompt` route (removed F7 A2 pt.2), the
> `profileRecordToLexicon` transformer + `packages/core/services/atproto-lexicon.ts`
> (deleted in E2), and core-api as the canonical prompt store (retired —
> canonical prompts/replies now live in **Antiphony**, `api.antiphony.dev`,
> fronted by the BFF). PR #509's publish MVP no longer exists in the codebase.
> The surviving atproto surface is **login/identity only**: the apps/web OAuth
> cluster (`authorize`, `authorize-login`, `callback`, `client-metadata.json`,
> `consume-token`) plus the BFF system routes (`system-atproto-signin`,
> `system-atproto-session`, `system-atproto-state`, `system-bluesky-identity`).
> Nothing publishes to a PDS today. The *intent* below still holds; it is a
> **from-scratch build**, not a follow-up on existing code.

> **✅ "Is 3c about posting to Bluesky?" — SETTLED 2026-07-19. No: 3c is
> profile publishing.** The question was raised because the label reads like
> post publishing. Checked against three independent sources, all agreeing:
>
> 1. **The numbering is a collision, and that is the whole confusion.**
>    **Phase 4c** = *prompt* publishing (posting to a PDS / Bluesky) — that is
>    the reading that felt right, and it is a real thing that existed.
>    **3c** is one of the numbered **follow-ups (3c–3e)** to Phase 4c, first
>    written in `a221a72a` and unchanged since: *"3c — Profile publishing
>    (~3h)."* Two adjacent atproto items, one digit apart, different work.
> 2. **The lexicons are actor records, not post records.** 3c publishes via
>    `NSID.Profile` (`com.voxpop.actor.profile`) / `NSID.ActorProfile`
>    (`dev.antiphony.actor.profile`) — `packages/shared/nsid.ts:15,20`, both
>    mapping to the `users` collection. Post publishing would go through
>    `NSID.AudioPost` (`dev.antiphony.audio.post`), which 3c never touches.
> 3. **`specs/channels.md:251` independently describes it the same way** —
>    *"Profile publishing (3c) is the channel's Configure action"*.
>
> So the registry description is correct and needs no restructuring.
>
> **But the instinct behind the question found a real gap.** Posting prompts to
> Bluesky *did* ship — Phase 4c MVP, PR #509 (`docs/roadmap.md:14`: *"✅ MVP
> complete … AT URI round-trip lookup is functional"*) — and was then **deleted**:
> the `/api/v1/atproto/publish-prompt` route in F7 A2 pt.2, the
> `profileRecordToLexicon` transformer with `packages/core` in E2. **Nothing in
> this registry tracks bringing it back.** The section below covers only 3c
> (profile) and the publish-status UI. If prompts-to-Bluesky is still wanted,
> it is **untracked work needing a fresh entry**, not a sub-task of 3c — and it
> would be a from-scratch rebuild against Antiphony + the DPoP constraint below,
> not a revert of #509.

Optional AT Protocol publishing polish. Reply publishing is **blocked
separately** — deferred until AT Protocol supports private posts (replies carry
private + premium AI output fields, so a public PDS record would leak them;
decided 2026-06-22). Reference: `specs/archive/4c-atproto-prompts.md`,
`docs/roadmap.md` § Phase 4c.

**Scope (posture unchanged 2026-06-22; paths re-derived 2026-07-17).** A PDS
record is a **non-canonical share artifact** (the canonical prompt lives in
Antiphony; responses happen on Vox Pop via the URL in the post). That makes
durable retry overkill, so **3d and 3e are dropped** (see below). The surviving
work is 3c, and it should land **inside the Channels IA** (`specs/channels.md`),
whose Phase-1 read-model already exists in the BFF
(`GET /api/v1/users/me/channels`, `users-channels.ts`) — Bluesky is modeled
there as a first-class **outbound channel** (status pill + enable toggle +
Configure; a later phase promotes it to an `atproto`/`bluesky` connector type).

- **3c — Profile publishing (from scratch; the old ~3h estimate assumed a
  transformer that no longer exists).** `profileRecordToLexicon` is **gone**
  (it was in the deleted `packages/core`); a replacement must be written against
  `@antiphony/shared`'s NSID map (`NSID.Profile` / `NSID.ActorProfile` in
  `packages/shared/nsid.ts`). **Open question before sizing — where the publish
  orchestrator lives.** Publishing needs the user's **DPoP-bound** session, and
  DPoP tokens can't be handed to another service; today only the apps/web atproto
  routes (`callback` / `consume-token`) hold that session, so a BFF-side publish
  route can't simply restore it. Decide apps/web-orchestrated vs. a new BFF seam
  against that constraint — don't assume the pre-Stream-4 apps/web mechanism
  ports. Trigger UX: the Configure action / toggle under the **Bluesky outbound
  channel** (Channels IA), or auto-publish on profile save when an AT Proto
  identity is linked. (The `rssFeedUrl`-from-primary-org piece is the separate
  `TODO(profile-rssfeed)` above.)
- **Publish-status UI (replaces 3d).** The real risk from a failed publish is a
  *silent* one — the user believing a prompt reached Bluesky when it didn't.
  Cover it without a queue: persist a small publish state (`not-published` /
  `published` (store the `at://` URI) / `failed`) as app-layer enrichment on the
  prompt, surface it on the prompt and as the Bluesky channel's row status, and
  offer click-to-retry against the publish route built for 3c. Manual retry
  suffices because the publish is user-initiated and failures are either
  transient (retry later) or terminal (token revoked → must reconnect, which a
  background queue can't fix anyway).

**Dropped 2026-06-22:**

- ~~**3d — Background retry queue.**~~ Disproportionate for a non-canonical
  share artifact, and the Cloud Functions trigger would duplicate the OAuth /
  DPoP session machinery into the closed tier (DPoP-bound tokens can't cross
  the network — the reason publishing lives in apps/web in the first place;
  `specs/archive/4c-atproto-prompts.md` § "Crucial split"). If the posture ever flips
  to **PDS-canonical**, durability returns as something *stronger* than 3d —
  synchronous write-or-fail-the-create semantics — not this bolt-on queue, so
  dropping it now costs nothing toward that future. (PDS-canonical is Phase 5
  AppView + Phase II identity hosting bundled — see `docs/roadmap.md` § Phase 5
  and `specs/drafts/identity-roadmap.md`; not near-term, but the current pieces
  are forward-compatible.)
- ~~**3e — "Publish all my prompts" backfill UX.**~~ Only loss is deliberate
  resharing; the per-prompt manual-retry affordance above already gives a
  lighter version. Revisit only if resharing becomes a product ask.

---

### Passkeys — `[doc-only]`

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the `AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant; registration as a Settings-scoped helper). No code lands until product asks.

---

### Org tier billing reconciliation — `[doc-only]`

New orgs are created with `tier: 'business'` hardcoded (`packages/core/services/organizations.ts` `createOrganization`; schema default also `business` at `packages/shared/types/records.ts` `OrganizationRecordSchema`). This is deliberate — `business` is the entry-level paid org tier in the canonical two-track model (orgs are `business`→`enterprise`; commit `c49f2e7d`). But `POST /api/v1/organizations` is ungated and there is **no Stripe wiring**, so a new org lands at `business` with no `stripeCustomerId`/`subscriptionStatus` — it *looks* paid but isn't. Org `tier` is currently read nowhere that enforces anything (only surfaced read-only in `OrganizationViewSchema`), so the impact today is zero.

**When billing lands:** there's no signal to distinguish orgs that actually paid from orgs that defaulted to `business` at creation. Reconcile then — e.g. treat `business` without an active `subscriptionStatus` as unpaid, or backfill a `free`/grandfathered state. Tie this to the future `apps/billing/` service (`specs/data-separation.md`) and the org-creation gate in `docs/feature-gates.md`.

---

### Upload scanning (ClamAV) — `[doc-only]`

**Spec:** `specs/upload-scanning.md` — Recommended approach documented. Not urgent for beta.

---

### Embed widget carve-out (Phases 2–4) — `[doc-only]`

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 shipped (`apps/embed/` + `packages/embed-ui/` exist); Phases 2–4 deferred.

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

### Loading paradigm shift (SWR-style mutations) — `[doc-only]`

The SSR-heavy read paradigm — used by `(focus)/settings/page.tsx`,
`(dashboard)/dashboard/page.tsx`, `(dashboard)/layout.tsx`, the onboard page,
and the public profile / prompt pages — does an `await serverProxy.*` on
every navigation (cold loads do 1–N round-trips) and a full-layout
`router.refresh()` on every save. Three concrete improvements, deferred —
bigger than one PR:

- Replace `router.refresh()` with granular SWR-style mutations on the changed
  key only.
- Move heavy reads (orgs list, user profile) to client-side `useSWR` with a
  server-passed initial hydration value, so first paint stays warm but
  subsequent navigations hit the cache.
- Optimistic updates on form saves with rollback on failure, removing the
  perceived blocking save.

Only worth doing if cold-load latency becomes a measured pain.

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

## Open Design Questions — `[doc-only]`

Decisions needed before implementation can start. All entries below are
`[doc-only]` — record the decision here when made; don't open an issue.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | **Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service vs. staying in apps/web? | `specs/data-separation.md` § 13 |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on `apps/core-api` or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from the `(focus)` group into `/dashboard/settings` + `/dashboard/prompts/new`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary (heavy Firebase SDK off anonymous routes) — see [Recorded decisions](#recorded-decisions) below. Don't move `/onboard` (it's a pre-auth route). | this doc + `docs/README.md` § Intentional decisions |
| 8 | **Schema distribution + model-ownership enforcement** — How should the canonical data model reach each consumer, and how do we enforce that only core-api authors it? See the detail block below. | this doc; `specs/decoupling-migration.md`; `specs/data-separation.md` |

> **#8 detail — Schema distribution: shared package vs generated-from-OpenAPI.**
> The runtime split is already done (Phase 4a: `apps/web` is a pure HTTP client
> and cannot write canonical data) and schema *authorship* is already
> effectively core-owned — `apps/web` consumes `@vox-pop/shared` almost entirely
> as **type-only View imports** and never defines `*RecordSchema` or the request
> `api-codecs`. The open decisions are about **enforcement** and **distribution
> channel**, not runtime separation:
>
> - **Distribution (a) — shared workspace package (today).** Consumers import
>   `packages/shared` at compile time. Ergonomic, zero overhead, but couples the
>   consumer to the monorepo. Right for `apps/web`/`mobile`/`functions` *while
>   they live in this repo*.
> - **Distribution (b) — published OpenAPI contract.** Consumers generate a
>   client/types from `apps/core-api/openapi.json` — how a third-party app
>   (and the "apps/web is an example app on the open core" positioning, #595)
>   would consume it. The true "completely separate" end-state; cost is a codegen
>   pipeline + loss of direct View-type ergonomics.
> - **Enforcement gap.** `packages/shared` is a monorepo workspace shared by
>   core-api, web, mobile, and functions, so "a client edits the canonical model"
>   is prevented today by **convention** (commit shared changes on master), not a
>   wall.
>
> **Leaning (not yet decided):** keep (a) for in-repo consumers; treat
> `openapi.json` as the versioned contract at the repo boundary (external clients,
> and any consumer once extracted); add a `CODEOWNERS`/lint guardrail on
> `packages/shared/types/records.ts` + `api-codecs.ts` so canonical-model changes
> require core review. Lock + version the model pre-beta. Revisit full
> generated-client decoupling for `apps/web` only if/when it leaves the monorepo.
>
> **Execution in flight — `vox-pop-core/specs/plan-a-core-api-contract.md` (Plan
> A).** That plan operationalizes this ODQ: A6 (dependency-direction lint —
> `packages/core`/`shared` must not import `apps/*`) is the enforcement half, and
> A5 (committed public-surface snapshot + CI diff guard) locks *which* endpoints
> are public. Note A5 guards surface **shape** (path+method), not field-level
> contract drift (e.g. the `maxLength 100→80` the `openapi.json` regen fixed) —
> that field-level versioning is Plan D (versioned `@vox-pop/shared`). A1–A7 are
> private-repo work (`apps/core-api` routes + CI).

### Recorded decisions

- **Keep the `(focus)` route group (2026-06-04).** Investigated whether `(focus)` (`/prompts/new`, `/settings`, `/onboard`) hurts navigation performance. It does **not**: the persistent `AppLayout` shell stays mounted across dashboard ↔ focus nav, and the React Query cache + auth state survive (QueryClient lives at the root in `ClientProviders`; the Firebase adapter is a module singleton, so the per-group `AuthenticatedProviders` remount doesn't reset auth). The group exists deliberately to fix an auth-boundary mismatch (PR #397 — sheet overlays sat above the Firebase auth boundary) and to keep the Firebase SDK off anonymous routes. Only side cost is the `NotificationManager` FCM re-registration noted above. **Verdict: no structural change.**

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
