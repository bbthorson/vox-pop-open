# Beta Readiness — Inbox, Prompts & core-api

A pre-beta audit + punch list for the three user-facing surfaces that ship at
beta:

| Surface | Code | Role |
| :--- | :--- | :--- |
| **Inbox** | `apps/web` | Creator dashboard (replies, prompts, people, settings) |
| **Prompts** | `apps/public` | Anonymous respondent capture flow (`/[handle]`, `/[handle]/[promptId]`) |
| **core-api** | `apps/core-api` | Canonical REST API backing both |

**Audit date:** 2026-06-23 · **Auditor:** code audit (Claude) · **Branch:** `fix/public-header-width`

**Dimensions audited (per the beta gate):** correctness & data integrity,
security & authz, public respondent UX, observability.

> **Headline:** The codebase is mature and security-conscious. There are **no
> open authz/data-integrity holes** found in this pass. The beta-blocking gaps
> are in **observability** (we'd be flying blind on beta bugs) and one missing
> **error boundary on the public flow**. Everything else is should-fix polish.

---

## Severity legend

- 🔴 **Blocker** — fix before inviting beta users.
- 🟡 **Should-fix** — fix during the beta window; not launch-gating.
- 🟢 **Post-beta** — track, schedule later.
- ✅ **Verified healthy** — audited and confirmed solid (no action).

Each finding is tagged with the surface(s) and dimension.

---

## 🔴 Blockers

### B1. No error-reporting service wired anywhere
**Surface:** all · **Dimension:** observability

> **✅ Resolved (2026-06-23, branch `feat/beta-readiness-error-reporting`)** —
> log-based GCP Error Reporting wired across all three deployables via
> `packages/shared/observability/report-error.ts` (emits a `ReportedErrorEvent`
> to stderr; no SDK/secrets). core-api reports in the error-handler's unhandled
> branch; web + public report server errors via `instrumentation.ts`
> (`onRequestError`) and client errors via `/api/client-error` (POSTed from the
> error boundaries).

`grep` for `Sentry` / `captureException` across `apps/web`, `apps/public`, and
`apps/core-api` returns **nothing**. core-api logs structured events via pino
(68 call sites) and the web error boundaries exist, but nothing ships an
exception to an external sink. During beta, a crash on a respondent's phone or
an RSC throw in the dashboard is invisible unless we happen to be tailing App
Hosting logs at that moment.

**Why beta-blocking:** the entire point of a closed beta is to catch bugs we
didn't. Without aggregation we can't.

**Fix:** wire a single error sink (Sentry or GCP Error Reporting) into all
three deployables — the web `error.tsx` / `global-error.tsx` boundaries, the
new public `error.tsx` (see B2), and core-api's `onError` handler
(`apps/core-api/src/middleware/error-handler.ts`). Tag events with the existing
`requestId` so client + server reports correlate.

### B2. `apps/public` has no `error.tsx` boundary
**Surface:** prompts (public) · **Dimension:** public UX + correctness

> **✅ Resolved (2026-06-23)** — added `apps/public/src/app/error.tsx`: branded
> (matches `not-found.tsx`), "Try again" via `reset()`, and reports to the B1
> sink via `/api/client-error`.

`apps/public/src/app/` has `not-found.tsx` but **no `error.tsx`**. Any uncaught
throw in the respondent flow (a serverProxy failure, a hydration mismatch,
core-api 500) renders Next.js's default unstyled error screen — on the single
most important first-impression surface, for anonymous users who will simply
leave.

**Fix:** add `apps/public/src/app/error.tsx` (and consider a route-scoped
`[handle]/error.tsx`) with a branded "something went wrong, try again" state
and a reload affordance. Wire it to the B1 error sink.

---

## 🟡 Should-fix (during beta window)

### S1. Multipart uploads buffer the full body before the size check
**Surface:** core-api · **Dimension:** security (DoS)

Both `audio-upload.ts` and `audio-upload-pending.ts` call
`await c.req.formData()` — which parses the **entire** body into memory —
*before* the `file.size > MAX_SIZE` (25 MB) guard runs. A client can stream a
multi-hundred-MB body and force the allocation before we reject it. The
anonymous endpoint is mitigated by `RATE_LIMITS.sensitive` (5/hr/IP) and the
authed one by `RATE_LIMITS.hourly`, so this is throttled, not open — but it's
still a cheap memory-pressure lever.

**Fix:** reject early on `Content-Length` header before parsing, or stream the
multipart with a hard byte cap. Low effort, closes the window.

### S2. `apps/web` still emits ~64 `console.*` calls instead of structured logs
**Surface:** inbox · **Dimension:** observability

core-api uses pino; `apps/web` has ~64 non-test `console.*` calls. CLAUDE.md
already flags the pino migration as post-Phase-4a debt. For beta diagnostics,
unstructured `console` lines in App Hosting are hard to filter/correlate.

**Fix:** at minimum, route error-level `console.error` sites through a
structured logger + the B1 sink. Full pino migration can stay post-beta.

### S3. `apps/public` has no route-level loading state
**Surface:** prompts (public) · **Dimension:** public UX

No `loading.tsx` / Suspense fallback in `apps/public/src/app`. Pages are RSC
with `revalidate = 60`, so a cold/uncached render (slow network, cache miss)
shows a blank screen with no skeleton while core-api is queried.

**Fix:** add a lightweight `loading.tsx` skeleton for `[handle]` and
`[handle]/[promptId]`.

### S4. Accessibility is thin on the public capture flow
**Surface:** prompts (public) · **Dimension:** public UX

`apps/public` components have only ~12 `aria-*` attributes and 2 `alt=`
attributes total. The recorder (in `packages/embed-ui`) handles mic-permission
errors well, but the surrounding capture page hasn't had an a11y pass — labels,
focus management on the record button, and screen-reader state for the
recording lifecycle.

**Fix:** dedicated a11y pass on `apps/public/src/components/public/*` — focus
order, the record/stop control's `aria-pressed`/live-region status, and image
alts.

### S5. Dashboard tabs don't surface fetch errors (top should-fix)
**Surface:** inbox · **Dimension:** correctness / public UX

> **✅ Resolved (2026-06-23)** — `isError` + retry threaded into all three tabs
> (Replies via `use-reply-feed` → `ReplyFeedPanel`; Prompts via
> `use-dashboard-data` → `PerformanceListPanel`; People via `PeoplePageClient`),
> each rendering an `EmptyState` error variant with a "Try again" action distinct
> from the empty state.

None of the three inbox tabs distinguish a **failed fetch** from a genuinely
empty result:

- **Replies** — `use-reply-feed.ts:125` exposes `error`, but `RepliesTab`
  passes only `isLoading` into `ReplyFeedPanel`. On a failed load the panel
  renders `EmptyState "No replies yet"` — a creator whose inbox errored is told
  they have no replies.
- **Prompts** — `PerformanceTab` reads `allPrompts` from `useDashboardData` and
  passes no error/loading signal; same misleading "No prompts yet" on failure.
- **People** — `PeoplePageClient` gates on `isLoading || !data` → after
  React Query exhausts retries (`isError`, `data` undefined) it shows the
  **skeleton forever**, never an error.

None offer a retry. This pairs badly with B1: today these failures are both
*invisible to us* and *misleading to the user*.

**Fix:** thread `isError` (+ a retry action) from each hook into the panels;
render an error state distinct from the empty state. The error pattern in
`PeoplePageClient`'s comment (let `getData` throw → React Query error state)
is the intended design — it just isn't rendered.

### S6. Dead client-write rules on Storage `prompts/` and `replies/` paths
**Surface:** core-api / storage · **Dimension:** security (abuse / cost)

> **✅ Resolved (2026-06-23)** — `allow write: if false` on both the `prompts/`
> and `replies/` blocks in `storage.rules` (reads were already denied). Safe:
> the only client-SDK storage write left is avatars, and all `functions/` +
> core-api access uses the Admin SDK (bypasses rules).

`storage.rules` still grants authenticated clients `allow write` (≤50MB,
`audio/*`) on `prompts/{userId}/…` and `replies/{promptId}/{replyId}`. But the
only client-SDK storage write left in the codebase is **avatars**
(`SettingsForm.tsx`); all audio now flows through core-api's Admin SDK to the
`audio/` path. These two rules are dead — and they let any signed-in user write
arbitrary 50MB blobs straight to storage, bypassing core-api's 25MB cap, MIME
allowlist, rate limits, and prompt-live check.

**Fix:** set `allow write: if false` on both blocks (reads are already denied —
signed-URL-only). Note the **25MB vs 50MB** divergence is a symptom of the same
drift.

---

## 🟢 Post-beta (track, schedule later)

- **Upload AV scanning (ClamAV)** — already deferred in `docs/tech-debt.md`.
  Anonymous audio is stored before any content scan. Acceptable for a closed
  beta; revisit before public launch.
- **Full pino migration on `apps/web`** — see S2.
- **Rate-limit preset tuning** — presets are applied broadly and correctly
  (see V2); whether the specific numbers fit real beta traffic is a
  data-driven tune, not a pre-launch fix.

---

## ✅ Verified healthy (audited, no action)

These were checked this pass and are solid — recording them so we don't
re-litigate during the beta scramble:

- **V1. System-to-system auth** (`middleware/system-auth.ts`): shared-secret
  bearer, **fail-closed** when unset/too-short (503), constant-time compare,
  ≥32-char min-length enforced. All 6 `system/*` routes apply
  `requireSystemAuth()`. End users cannot reach them.
- **V2. Rate limiting**: applied per-route across the surface. The only route
  files without `rateLimit` are the `system/*` endpoints — and those are
  shared-secret gated (not user-reachable). User + anonymous endpoints are all
  throttled.
- **V3. Authz / ownership**: reply mutations verify
  `prompt.record.authorId === uid` and 403 on mismatch
  (`replies.ts`). Public prompt page re-checks the prompt belongs to the
  resolved handle/org before rendering (`[promptId]/page.tsx`).
- **V4. Anonymous upload hardening** (`audio-upload-pending.ts`): validates
  size (512B–25MB), MIME allowlist, and that `promptId` resolves to a **live**
  prompt before persisting; IP-hash rate-limited; pending rows are
  prompt-scoped and the reply-bind refuses mismatch.
- **V5. No anonymous reply spam**: `POST /replies` requires auth. The anonymous
  path is upload-pending → authenticated bind, so every reply is tied to an
  identity.
- **V6. Recorder failure UX** (`packages/embed-ui/use-audio-recorder.ts`):
  distinct, human messages for mic-denied / no-mic / generic-failure; releases
  tracks on stop.
- **V7. No N+1 hydration**: no singular `hydratePrompt`/`hydrateReply` inside
  loops/maps — batched hydration is used as CLAUDE.md mandates.
- **V8. Response envelope + validation**: enforced by ESLint
  (`no-success-envelope-extras`); errors go through `errorEnvelope(c, ...)`;
  Zod codecs validate I/O.
- **V9. Web error boundaries**: `error.tsx` + `global-error.tsx` present in
  `apps/web` (only `apps/public` is missing one — B2).
- **V10. API hardening**: security headers + strict CSP global, CORS via
  `ALLOWED_ORIGINS` allowlist, request-id propagation.
- **V11. Firestore rules** (`firestore.rules`): secure-by-default. Client writes
  to `users` are an **allowlist** (only `displayName`/`bio` mutable; tier,
  handle, phone, etc. immutable); prompt/reply writes are API-only (`if false`);
  enrichment namespaces fully blocked; org creation blocked + updates
  admin-gated; user `list`/enumeration blocked; handle creation length/charset
  validated.
- **V12. Storage rules** (`storage.rules`): all audio **reads denied** —
  playback is signed-URL-only via the core-api proxy. The `audio/` + `pending/`
  paths have no client-facing match block, so client-SDK access is default-deny
  (writes go through Admin SDK). Avatar writes are UID-prefixed + size/MIME
  capped. (Caveat: dead `prompts/`/`replies/` write rules — see S6.)
- **V13. Dashboard empty states**: a shared `EmptyState` component is used
  consistently across every list + detail panel (replies, prompts, people),
  with a search-vs-empty copy distinction ("No matches" vs "No prompts yet").
  The gap is *error* states, not *empty* states — see S5.

---

## ⬜ Still to audit (not covered in depth this pass)

Honest gaps in coverage — recommend a follow-up before beta:

- ✅ **Dashboard empty states & rules — DONE (2026-06-23 follow-up):** dashboard
  empty states verified healthy (V13); the real gap is error states (S5).
  Firestore + Storage rules reviewed — strong overall (V11/V12), one dead-rule
  cleanup (S6).
- **End-to-end happy path** — a full manual run of the respondent → creator
  loop on real devices (see the QA checklist below). Still outstanding.
- **Email/notification deliverability** — not in scope of this code pass.

---

## Beta QA checklist (manual eval before invites)

Walk these scenarios on a real phone + desktop before sending invites:

**Respondent (prompts / `apps/public`) — anonymous, mobile-first**
- [ ] Open `/@handle` for a real creator → profile renders, prompts listed.
- [ ] Open a prompt → record a reply → grant mic → submit → success state.
- [ ] **Deny** mic permission → clear recoverable error message.
- [ ] Submit on a flaky connection → no silent failure; retry works.
- [ ] Hit a nonexistent handle/prompt → branded not-found (not a stack trace).
- [ ] Force a server error (e.g. core-api down) → branded error state (B2).
- [ ] Screen-reader pass on the record button + recording status (S4).

**Inbox (`apps/web`) — authenticated creator**
- [ ] Fresh account (zero prompts, zero replies) → sane empty states everywhere.
- [ ] Force a feed/list fetch failure (core-api down mid-session) → each tab
      shows a real error + retry, NOT "No replies/prompts yet" or an endless
      skeleton (S5).
- [ ] Create a prompt → appears in Prompts tab.
- [ ] Receive a reply → appears in Replies; transcription-pending state is clear.
- [ ] People / Relationships tabs render with and without data.
- [ ] Settings: connect/disconnect a channel; sign out / back in.
- [ ] Login via Bluesky (the only inbox auth path) end-to-end.

**Cross-cutting**
- [ ] Confirm every error above shows up in the error sink (B1).
- [ ] Check App Hosting logs carry `requestId` correlation client↔server.

---

## Suggested sequencing

1. **B1 + B2** (error sink + public error boundary) — do these first; they make
   every subsequent beta bug *visible*.
2. Run the **QA checklist** with B1 live, so issues self-report.
3. **S1–S4** during the beta window as findings come in.
4. Schedule the **Still-to-audit** items (Firestore rules, dashboard
   empty-state sweep) as a fast follow.
