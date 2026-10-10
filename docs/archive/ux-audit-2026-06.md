# UX/UI Audit — June 2026

Three-pass UX audit of the three client surfaces — **dashboard**, **public
pages**, **embed** — with a dedicated deep-dive on the **authentication
experience** across all three. One pass ran the full local stack and toured
every surface in a real browser (screenshots in `docs/archive/ux-audit-2026-06/`;
the full 34-shot set lived in the ephemeral session container); two passes
were code-level reviews against `specs/design-system.md`,
`specs/design-system-public.md`, and `specs/auth-architecture.md`.

Companion: `docs/security-audit-2026-06.md` (same branch). Security findings
are excluded here.

---

## Executive summary

The product's core conversion surface is in good shape where it matters most:
the public prompt page is instantly comprehensible (LISTEN / prompt /
REPLY), recording starts without a login wall, the recording **survives** the
auth round-trip, and empty states across the dashboard are genuinely
well-crafted. The auth architecture's typed error catalog and the embed's
pending-upload redirect design are better than industry norm.

The highest-impact problems cluster in four places:

1. **The standalone embed ships unbranded** — a CSS `@import` ordering bug
   drops the entire design-token sheet, so third-party sites get a
   black-and-white widget; short embed sizes also clip both buttons.
2. **The public header mangles the creator handle** (`@%40devtester`) on every
   profile/prompt page — the only creator attribution on the page is broken.
3. **OTP autofill is dead** (`autoComplete="one-time-code"` missing on the
   actual OTP inputs) on the product's only mainstream sign-in method.
4. **Session expiry and upload failure are silent dead-ends** — no 401→login
   redirect, no visible "your recording is safe, tap to retry" framing.

Almost everything in the High list is a small, contained fix.

---

## Authentication experience (cross-surface)

### High

- **A1 — OTP inputs missing `autoComplete="one-time-code"`.**
  `apps/web/src/components/public/OtpInput.tsx:117-126` — the six digit
  inputs lack the attribute (the spec'd `LoginWidget` input has it, but OTP
  entry is delegated to `OtpInput`). Kills iOS "From Messages" one-tap fill
  and Android WebOTP. Users hand-transcribe six digits on the highest-friction
  step of the only sign-in method. *Fix:* add the attribute to each input
  (and `inputMode="numeric"` if absent).
- **A2 — No 401→login path on session expiry mid-dashboard.**
  When both the `__session` cookie and the Firebase token are stale,
  `authenticated-client.ts:51` retries once then throws; there is no global
  React Query `onError`, so panels go blank with a generic toast while the
  header still looks signed in — a broken half-authenticated state. *Fix:*
  global 401 handler in the QueryProvider (or `use-authed-query.ts`) →
  `/login?redirect=<current path>` with "Your session expired" copy.
- **A3 — Server-side auth bounces drop the return path.**
  `require-session.ts:35` and `require-profile.ts:57` redirect to bare
  `/login` (no `?redirect=`); only `middleware.ts:70` threads it. Related:
  the Bluesky OAuth round-trip also discards `?redirect=` —
  `complete-atproto-login/page.tsx:57` hardcodes `/dashboard`. Deep links
  silently land on the dashboard. *Fix:* thread the pathname through both
  RSC helpers and the AT Proto `state` blob.
- **A4 — Notification-permission modal fires ~2s after first login and
  re-fires on every navigation.**
  `PermissionCheckModal.tsx:20-33` — "Maybe Later" is only `useState`, so the
  modal returned 4 times in one session (screenshot
  `auth-06-postlogin-dashboard-settled.png`). Asking before first value +
  nagging is how you get permanently denied at the browser level. *Fix:*
  persist dismissal (localStorage + server pref) and trigger on a meaningful
  event (first reply received), not route mount.

### Medium

- **A5 — "Sign in" flash for authenticated users on public prompt pages.**
  `PublicPromptHeaderActions.tsx:36` (documented in-code): SSR snapshot is
  always signed-out, so logged-in visitors see "Sign in" for ~100-300ms on
  the most important conversion page. *Fix (short):* render nothing until
  the adapter leaves `hydrating`. *Fix (right):* server-render the variant
  from the `__session` cookie.
- **A6 — Embed→site auth handoff lacks context.** When arriving with
  `?pending=`, the auth sheet auto-opens with only "Sign in to send your
  reply" (`AuthGateSheet.tsx:49`); nothing tells the user their recording is
  safe. *Fix:* contextual subtitle on the `?pending=` path: "Your recording
  is ready — sign in to send it."
- **A7 — Bluesky error codes mostly fall through to generic copy.**
  `LoginWidget.tsx:394-399` maps 2 of ~6 callback error codes; misconfig and
  invalid-state read identically to transient errors. The excellent
  `auth-error-messages.ts` catalog pattern isn't applied to AT Proto codes.
- **A8 — Assorted login-flow polish:** no pending state on "Send code"
  during the multi-second reCAPTCHA wait (visual run, `auth-04`); no
  spinner persistence before the Bluesky redirect navigation
  (`LoginWidget.tsx:435-444`); no `autoFocus` on the new-user name field
  (`:629`); raw Firebase error string fallback in the OTP catch block
  (`:328-335`); visible focus rectangle on the login `<h1 tabIndex={-1}>`
  (`LoginCard.tsx:16`, screenshot `auth-03-login-page.png`); "Welcome back"
  copy keyed off mere presence of `?redirect=` (`LoginCard.tsx:11`), so
  first-time visitors with shared links get returning-user copy; login
  `<Suspense>` has no fallback (`login/page.tsx:8`).
- **A9 — Dev Login strands you on /login** (dev-only but it's the documented
  onboarding path): `LoginWidget.tsx:456-470` never consumes the returned
  `customToken`, so the client guard bounces the `router.push('/dashboard')`.

### Low

- Sign-out is buried at the bottom of a long Settings page with no user
  menu in the chrome (`auth-07`/`dashboard-08`); lands on `/` (fine, given
  the marketing page is live).
- No resend-code affordance in the public-page `AuthGate` OTP phase (the
  login widget has one).
- "Different number" link at `text-muted-foreground/60` likely fails WCAG AA
  contrast (`OtpInput.tsx:155-162`).
- `complete-atproto-login/page.tsx:5,42,65` calls the Firebase SDK directly,
  bypassing the AuthPort pattern and relying on a manual session POST —
  wrap the route in `AuthenticatedProviders` and go through the adapter.

### Done well

Signed-out `/dashboard` redirects cleanly with `?redirect=` and no protected
flash; the OTP step UI (6-box, resend countdown, "Different number") is
solid; the AppLayout/stub-adapter trap is fully defended (header reads no
auth state); the typed `auth-error-messages.ts` catalog with `assertNever`
is exemplary; recordings survive the auth round-trip; redirect validation
is tight; double-submit protection exists at the right spots.

---

## Dashboard

### High

- **D1 — Layout shift on load:** the skeleton renders the reply list
  full-width, then the page snaps into the two-pane split — everything
  jumps ~50% left (`dashboard-01-home-loading.png` vs
  `dashboard-02-home.png`). Make the skeleton match the final geometry.
- **D2 — Contradictory prompt-row metadata:** "3 replies · No replies yet ·
  —" on one row (`dashboard-03-performance-tab.png`). The last-reply
  timestamp fallback says "No replies yet" even when `replyCount > 0`, and
  the trailing bare "—" reads as a glitch.
  `panels/PerformanceListPanel.tsx:146-148`.
- **D3 — Performance/People panels have no loading skeleton:** in-flight
  client fetches render the *empty state* ("Your audience lives here") —
  perceived data loss on slow connections. Mirror `ReplyFeedPanel`'s
  skeleton rows (`ReplyFeedPanel.tsx:227-231`) in
  `PerformanceListPanel.tsx` / `PeopleListPanel.tsx`.
- **D4 — Settings avatar upload is keyboard-inaccessible:** bare
  `div onClick` with no role/tabIndex/label
  (`SettingsForm.tsx:406-432`). Convert to a labeled `<button>`.
- **D5 — Sentiment bars hardcode `bg-emerald-500/amber-400/rose-500`**
  (`PerformanceDetailPanel.tsx:168-179`, `PerformanceListPanel.tsx:179-181`)
  — direct violation of design-system § 6; will break under theming. Add
  sentiment tokens to `globals.css` + Tailwind config.

### Medium

- **D6 — Prompt detail pane is a dead end:** shows "Replies 3" but no reply
  list or link — users must return to the inbox and correlate manually
  (`dashboard-11`). Add a per-prompt reply list or "View replies →".
- **D7 — Selection state is full-saturation orange with muted-gray metadata
  on top** — likely contrast failure (`dashboard-10`, `dashboard-12`).
- **D8 — Sentiment bar is 4px and color-only** in list rows, no
  legend/text; legend exists only in the detail panel
  (`PerformanceListPanel.tsx:169-183`).
- **D9 — A11y duplications/gaps:** `NotesField.tsx:64` renders its own
  "Notes" `<h4>` under the callers' headings (double heading for AT);
  unread dot is `title=`-only (`PersonDetailPanel.tsx:340` — add
  `sr-only`); `DashboardListRow.tsx:104` selected rows lack
  `aria-pressed`/`aria-current`.

### Low

- People search misses `displayName` (`PeopleListPanel.tsx:46-49`).
- `bg-black/40` avatar overlay invisible in dark mode
  (`SettingsForm.tsx:420`) — use `bg-foreground/40`.
- Back-button breakpoint drift: `md:hidden` (`PersonDetailPanel.tsx:146`)
  vs `lg:hidden` (`ReplyDetailPanel.tsx:68`) in the same shell.

### Done well

Empty/zero states are excellent everywhere ("No Reply Selected", "Select a
Contact"); the reply detail hierarchy (player → transcription → private
notes → "View in People") is coherent; the People CRM pane is clean; New
Prompt's single "Tap to record" target is focused and on-brand;
`DashboardListRow` centralizes selection/keyboard-nav well; `NotesField`
auto-save with "Saved" indicator is a nice touch; SSR-hydrated first inbox
page avoids the common dashboard spinner.

---

## Public pages

### High

- **P1 — Creator handle double-encoded in the header: `@%40devtester`**, on
  every profile and prompt page, desktop and mobile, linking to the broken
  `/@%40devtester` (`public-03-prompt-page.png`). The only creator
  attribution on the prompt page is corrupted.
  `use-layout-variant.ts:106` strips a literal `@` but the segment is
  percent-encoded — `decodeURIComponent(sub)` first. (Consumed by
  `PublicPromptHeaderActions.tsx:16`.)
- **P2 — Prompt page lacks creator context beyond the (broken) header
  handle:** no name/avatar/bio anywhere on `/[handle]/[promptId]` — a
  visitor from a shared link can't tell whose question this is.

### Medium

- **P3 — Share button gives no clipboard confirmation** on the
  `navigator.share`-less desktop fallback
  (`PublicPrompt.tsx:417-421`) — swap to "Copied!"/check icon for ~1.5s.
- **P4 — Marketing-page headings skip `font-heading` (Arvo)**
  (`(marketing)/page.tsx:33,62,93,121,186,194,216`) — body font at the
  top-of-funnel brand moment.
- **P5 — Public 404 renders in workspace register**
  (`(public)/not-found.tsx`): Shadcn button + sans type, no
  `theme-editorial` — jarring next to the warm-paper public pages.

### Low

- Two separate tiny carousel-dot clusters on the profile page read as
  noise (`public-02`).
- Prompt OG image renders the dots horizontally while the page (mobile,
  the main share target) stacks them vertically
  (`[promptId]/opengraph-image.tsx:77-133`).

### Done well

The prompt page first impression is genuinely strong — instantly
comprehensible, "Your response is private." reassurance, recording starts
on tap with auth correctly deferred to submission, graceful no-microphone
error copy. 390px mobile stacks perfectly. Dynamic OG images for both page
types with brand fonts. The marketing homepage is polished end-to-end.

---

## Embed

### High

- **E1 — Standalone embed renders completely un-themed** (black & white, no
  brand orange — `embed-01-480x320.png` vs the correctly-themed web
  `?mode=embed` in `embed-03-web-mode-embed-480x360.png`). Root cause:
  `apps/embed/src/embed.css:8` puts
  `@import '@vox-pop/design-tokens/tokens.css'` *after* the `@tailwind`
  directives, so PostCSS drops it (Vite warns "@import must precede all
  other statements"). **One-line fix: move the import to line 1.**
- **E2 — Short embeds clip both buttons:** at 480×320 (typical inline size)
  the play and record circles are cut off; same at 480×360 for web's
  `?mode=embed`. The vertical stack needs a compact/horizontal variant
  below ~500px height. 360×600 is fine.
- **E3 — Upload failure inside the embed is a silent dead-end:** on
  `submitPendingEmbed` failure the dot returns to review phase with the
  in-dot error suppressed (because `onError` routes it outside the clipped
  circle) and no retry framing (`embed-ui/ReplyDot.tsx:311-314`); same
  pattern on-domain at `:395-404` — the Send button gives no "Retry"
  affordance, so users may assume the recording is lost and discard it.
  *Fix:* "Your recording is safe — tap Send to try again" copy + relabel
  the button on error.

### Medium

- **E4 — Raw error strings rendered to end users:** the embed shows the
  browser's "Failed to fetch" centered on white on API failure
  (`apps/embed/src/App.tsx:83,88,101`). Branded generic message + retry.
- **E5 — `widget.js` hardcodes `min-height: 600px`** (`widget.js:11`) while
  content tops out ≈560px (far less at narrow widths) — big empty gap
  below short embeds. Drive it from the `height` attribute or a CSS
  custom property.

### Low

- `console.log` of mimeType on every recording
  (`embed-ui/hooks/use-audio-recorder.ts:45`).
- Dev-flow footguns: `apps/embed/.env.example` points at stale ports
  (`:8080`/`:9002` vs actual `:8090`/`:3000`) and core-api's default
  `ALLOWED_ORIGINS` omits `:5173`, so the README embed dev flow fails with
  CORS out of the box.

### Done well

`widget.js` is a well-designed custom element (shadow DOM,
`allow="microphone"`, domain sniffing so one script serves localhost and
prod); error/not-found states exist; the recording state machine covers
permission denial, discard, preview, and upload failure paths; the
pending-upload + top-frame redirect auth design avoids popup-blocker/ITP
pain entirely.

---

## Suggested fix order

1. **One-liners with outsized impact:** E1 (CSS import order), P1
   (`decodeURIComponent`), A1 (`autoComplete="one-time-code"`), D2
   (metadata fallback logic).
2. **Conversion protection:** E3/A6 (recording-is-safe retry + handoff
   copy), A4 (notification modal persistence + timing), E2 (compact embed
   layout).
3. **Session correctness:** A2 (global 401 handler), A3 (redirect
   threading incl. Bluesky).
4. **State coverage & a11y batch:** D1, D3, D4, D5, D9, P3.
5. Remaining Medium/Low opportunistically.

## Screenshot index (committed subset)

| File | Shows |
|---|---|
| `public-03-prompt-page.png` | Prompt page (strong layout) + broken `@%40devtester` header |
| `embed-01-480x320.png` | Un-themed standalone embed, clipped buttons |
| `embed-03-web-mode-embed-480x360.png` | Correctly themed `?mode=embed` for comparison |
| `dashboard-01-home-loading.png` / `dashboard-02-home.png` | Skeleton→layout shift |
| `dashboard-03-performance-tab.png` | "3 replies · No replies yet · —" row |
| `auth-06-postlogin-dashboard-settled.png` | Notification modal interrupting first session |
| `auth-03-login-page.png` | Focus rectangle on login heading |
