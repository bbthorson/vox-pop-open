---
status: active
last_validated: 2026-12-02
---

# UX/UI & Accessibility Audit — December 2026 (`apps/public` & `apps/web`)

> **Closed out (2026-12-03, `fix/ux-audit-2026-12-batch-1`).** All Batch 1 (12 High), Batch 2 (18 Medium), and Batch 3 (Low) findings are remediated on this branch, alongside simplifying the dashboard Settings control to navigate directly to `/settings`, adding the empty-Inbox cold-start CTA, promoting `Download MP3` + adding `Copy` transcript in `ReplyDetailPanel`, and adding a 1-click "View your public page" link in `SettingsHub`.

Full-depth code-level and live browser audit of **`apps/public`** (post-Astro migration + marketing/docs sub-register) and **`apps/web`** (creator inbox, new prompt creation, share video, settings, onboarding, login, and admin), plus the shared primitives they consume from `@vox-pop/ui`, `@vox-pop/brand-ui`, `@vox-pop/web-auth`, `@vox-pop/design-tokens`, and `apps/embed/public/widget.js`.

Benchmarked against [`specs/design-system.md`](../specs/design-system.md), [`specs/design-system-public.md`](../specs/design-system-public.md), [`specs/frontend-patterns.md`](../specs/frontend-patterns.md), and [`docs/voice.md`](voice.md).

**Live verification:** Every route below was rendered against the local dev stack (`vox-pop-api` + PGlite seeded DB + Antiphony stub, `apps/web` on `:3000`, `apps/public` on `:3002`) in headless Chrome via Playwright across **Desktop (`1280×800`)**, **Mobile (`390×844`)**, and **Dark Mode (`prefers-color-scheme: dark`)**, running **axe-core WCAG 2.0/2.1 A & AA**, horizontal overflow checks, heading/landmark inspection, touch-target measurement, and targeted interactive probes. Automated baseline checks (`@vox-pop/design-tokens` lockstep + spec-header tests and `oxlint` across 1,299 files) all passed with 0 errors.

---

## Executive summary

The visual craft and architectural discipline across both apps are unusually strong: zero horizontal overflow on all 22 audited routes across desktop and mobile, `@vox-pop/design-tokens` lockstep tests pass cleanly, `apps/public`'s cross-origin `INBOX_BASE_URL` links and true HTTP 404s are rock-solid, and `BlueskyLoginWidget`'s ARIA combobox is well-engineered.

The issues cluster into **four clear themes**:

1. **Interactive & Accessibility Regressions Confirmed Live by axe-core:**
   - **Nested interactive controls (`nested-interactive`, serious)** on every `DashboardListRow` in `apps/web` Inbox & Prompts (buttons nested inside `<div role="button">`).
   - **Active sidebar contrast failure (`color-contrast`, serious)** in `apps/web`: `text-primary` on `bg-primary/10` measures **4.14:1** (fails WCAG AA 4.5:1).
   - **Unlabeled mobile `"Sign in"` link (`link-name`, serious)** on every `apps/public` capture/account page, and an **unlabeled `<iframe>` (`frame-title`, serious)** in `<vox-pop-prompt>` on the landing page.
   - **Muted copyright contrast failure (`color-contrast`, serious)** on `apps/public` (`text-muted-foreground/50` = **2.11:1**).
2. **Broken / Unwired Platform Mechanics:**
   - **`apps/public` dark mode is unwired** — mobile dark-mode users get a dark `#14110f` browser chrome bar above a bright light-mode page (`hasDarkClass: false`), making `.dark .theme-editorial` unreachable.
   - **Astro island isolation** breaks `PublicPageHeaderAction` (always stuck in `signed-out` state) and `ClientProviders`'s `ErrorBoundary` (cannot catch crashes in `PublicPrompt`, `PublicProfile`, `OrgPublicProfile`, or `MyReplies`).
   - **`DialogContent` has no `max-h` / `overflow-y-auto`**, so tall modals like `SharePromptDialog` (link + embed + portrait video player + 5 buttons) clip off-screen on phones and short laptops.
   - **Onboarding Step 2 `"Back"` button has no `type="button"`** inside `<form>`, so clicking Back submits the form.
   - **Login focus tug-of-war:** `BlueskyLoginWidget` sets `autoFocus` on the handle input, then `useEffect` immediately steals focus to `<h1 tabIndex={-1}>` (verified live: `document.activeElement` is `H1`, not `INPUT`).
3. **Form Labeling, Validation & Loading Consistency (`apps/web` & `apps/public`):**
   - `ProfileSettings` omits `htmlFor`/`id` on Display name, Bio, and Website, and never renders per-row `links[i]` validation errors.
   - `AccountSettings` phone/OTP linking and `AuthGate` phone input lack accessible labels, `<form>` Enter-to-submit, `autoComplete="one-time-code"` (in `AccountSettings`), and `role="alert"` on errors.
   - Zero creator-facing forms pass `Button`'s `isLoading` prop (only `admin/` uses it), so every primary coral submit button turns muted disabled grey while submitting.
4. **Landmarks, Headings & Touch Targets:**
   - Zero `<h1>` headings on all 3 primary dashboard tabs (`PanelHeader` renders `<span>`) and all 5 top-level `/admin` pages.
   - `AdminChrome` has no active-route indicator (`aria-current="page"`) on any nav link.
   - Dead `@tailwindcss/typography` `prose` classes on `/privacy`, `/terms`, and `/subprocessors` leave headings and paragraphs colliding with 0px vertical gap.

---

## `apps/public` Findings

### High

- **P-H1 — Mobile `"Sign in"` header link has an empty accessible name** *(Confirmed live: axe `link-name` serious)*
  - **Location:** `apps/public/src/components/public/PublicPromptHeaderActions.tsx:39-46`
  - **Root cause:** `<span className="hidden sm:inline">Sign in</span>` removes the text from the accessibility tree below `sm`, leaving only an unlabeled `<LogIn />` SVG inside the `<a>`.
  - **Fix:** Use `<span className="sr-only sm:not-sr-only">Sign in</span>` (or `aria-label="Sign in"` on `<a>`) and `aria-hidden="true"` on `<LogIn />`.

- **P-H2 — `<vox-pop-prompt>` embed `<iframe>` lacks a `title` attribute** *(Confirmed live: axe `frame-title` serious)*
  - **Location:** `apps/embed/public/widget.js:46` (mounted on landing hero via `apps/public/src/components/features/landing/DemoEmbed.astro:58`)
  - **Root cause:** `<iframe allow="microphone; screen-wake-lock" scrolling="no" style="overflow:hidden"></iframe>` omits `title`, failing WCAG 4.1.2 on `apps/public`'s landing page and every third-party site using the embed.
  - **Fix:** Set `title="Vox Pop voice prompt"` (or derive from a `title` attribute / handle on `<vox-pop-prompt>`).

- **P-H3 — `AuthGate` phone input has no accessible label and no `<form>` submission on Enter**
  - **Location:** `packages/web-auth/components/auth/PhoneInput.tsx:58-77`, `apps/public/src/components/public/AuthGate.tsx:285-317`
  - **Root cause:** `<PhoneInput variant="plain" />` renders `<input type="tel" placeholder="(555) 867-5309" />` with no `<label>` or `aria-label`. Unlike the `atproto` phase (`AuthGate.tsx:392`), the `dialpad` phase is not wrapped in a `<form onSubmit={...}>`, so pressing Enter does nothing.
  - **Fix:** Add an explicit `<label>` or `aria-label="Phone number"` to `PhoneInput`, wrap the `dialpad` phase in `<form onSubmit={...}>`, and use `type="submit"` on `"Send code"`.

- **P-H4 — Auth errors and status transitions in `AuthGate` and `OtpInput` are silent to screen readers**
  - **Location:** `apps/public/src/components/public/AuthGate.tsx` (lines 278-280,293-295,306-308,416,489-502); `apps/public/src/components/public/OtpInput.tsx` (lines 169-178,183-190)
  - **Root cause:** Error messages (`confirmError`, `notice`, `otpError`, `atprotoError`, `OtpInput` `error`) lack `role="alert"` and `aria-describedby`/`aria-invalid` wiring; `"Verifying..."` and `"Connected"` lack `role="status"`.
  - **Fix:** Add `role="alert"` to all error blocks, wire `aria-invalid`/`aria-describedby` to inputs, and add `role="status"` to status blocks.

- **P-H5 — `PublicPageHeaderAction` is permanently stuck in `signed-out` state due to Astro island boundary**
  - **Location:** `apps/public/src/layouts/PublicShellLayout.astro:20-24`, `apps/public/src/components/layout/SiteHeader.tsx:184-188`, `apps/public/src/components/public/PublicPromptHeaderActions.tsx:27-37`
  - **Root cause:** `PublicShell` is a separate `client:load` Astro island from `PublicPrompt` / `MyReplies`. `AuthenticatedProviders` is only mounted inside those page islands, so `useAuthState()` inside `PublicPageHeaderAction` always reads the default `stubAuthAdapter` (`signed-out`), making the `"My Dashboard"` signed-in state dead code.
  - **Fix:** Wrap `<SiteHeader variant="public" />` in `AuthenticatedProviders` inside `PublicShell`, or drop the unreachable `signed-in` branch.

- **P-H6 — Dark mode is unwired on `apps/public`, producing a dark chrome / light page mismatch** *(Confirmed live: `prefersDark: true`, `hasDarkClass: false`, `bodyBg: rgb(250, 248, 245)`)*
  - **Location:** `packages/design-tokens/src/theme.css`, `apps/public/src/layouts/RootLayout.astro` (lines 56,103), `packages/design-tokens/src/tokens.css:199-257`
  - **Root cause:** `tailwind.config.ts` uses `darkMode: "class"` and `RootLayout.astro:103` sets `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#14110f" />`, but nothing ever toggles `.dark` on `<html>`. Mobile dark-mode users get a dark espresso address bar over a light warm-paper page, and `.dark .theme-editorial` is completely unreachable.
  - **Fix:** Add a tiny synchronous `is:inline` script in `RootLayout.astro` `<head>` that syncs `.dark` on `document.documentElement` with `matchMedia('(prefers-color-scheme: dark)')`.

### Medium

- **P-M1 — Contrast failures on muted/alpha text, disabled `"That's me"`, and OG subtle text** *(Confirmed live: axe `color-contrast` serious, 2.11:1)*
  - **Location:**
    - `apps/public/src/components/layout/PublicShell.tsx:114` — `text-muted-foreground/50` (`#b4aca5` on `#faf8f5` = **2.11:1**)
    - `apps/public/src/components/public/OtpInput.tsx:221` — `text-muted-foreground/60` on `"Different number"`
    - `apps/public/src/components/public/AuthGate.tsx:251` — raw `<motion.button>` with `bg-primary text-primary-foreground disabled:opacity-50` (~2.2:1 while confirming)
    - `apps/public/src/lib/og/cards.tsx:63` (`packages/ui/src/config/brand.ts:59`) — `BRAND_COLORS.textSubtle` (`#666666`) on `#14110f` (~3.4:1 at 16px)
  - **Fix:** Replace `/50` and `/60` opacity modifiers with `text-ink-subtle` (4.96:1 on warm paper); use `<Button isLoading={isConfirming}>` in `AuthGate.tsx:247`; lighten `BRAND_COLORS.textSubtle` to `>= #8c8c8c`.

- **P-M2 — Scrollable code blocks on `/developers` are not keyboard-focusable** *(Confirmed live: axe `scrollable-region-focusable` serious on `390×844`)*
  - **Location:** `apps/public/src/components/developers/CodeBlock.astro` (rendered as `<pre class="overflow-x-auto ...">`)
  - **Root cause:** Horizontally overflowing `<pre>` elements have no `tabindex="0"`, so keyboard-only users cannot scroll clipped JSON/curl examples on mobile.
  - **Fix:** Add `tabindex="0"` and a focus-visible ring to `<pre class="overflow-x-auto ...">` (plus `aria-label` or `role="region"` if appropriate).

- **P-M3 — `AuthGate` text inputs use `border-rule` instead of `border-input` (fails WCAG 1.4.11 3:1 UI contrast)**
  - **Location:** `apps/public/src/components/public/AuthGate.tsx` (lines 304,414)
  - **Root cause:** `border-rule` (`~1.6:1` on raised white) is a decorative divider token; form inputs must use `border-input` (`>= 3.12:1`, per `specs/design-system.md § 6`).
  - **Fix:** Replace `border-rule` with `border-input` on both inputs.

- **P-M4 — Mobile marketing menu lacks Escape-to-close, `aria-controls`, outside-click dismissal, `<nav>` labels, and skip link**
  - **Location:** `apps/public/src/components/layout/SiteHeader.tsx` (lines 138,172-181,192-222), `apps/public/src/components/layout/PublicShell.tsx:86`, `apps/public/src/layouts/RootLayout.astro`
  - **Fix:** Add `Escape` key handler (returning focus to menu button), `id="mobile-nav"` + `aria-controls="mobile-nav"`, `aria-label` on each `<nav>`, and a `sr-only focus:not-sr-only` skip link targeting `<main id="main-content" tabIndex={-1}>`.

- **P-M5 — Dead `@tailwindcss/typography` `prose` classes leave legal pages with 0px vertical spacing**
  - **Location:** `apps/public/src/pages/privacy.astro` (lines 18,56-74), `apps/public/src/pages/terms.astro:18`, `apps/public/src/pages/subprocessors.astro` (lines 246,261-267)
  - **Root cause:** `@tailwindcss/typography` is not installed, so `prose prose-neutral dark:prose-invert` compiles to nothing; headings sit flush against body copy and consecutive `<p>` tags collide with 0px gap.
  - **Fix:** Remove dead `prose` classes and add `space-y-4` to `<section>` (or explicit `[&_h2]`/`[&_p]` spacing matching `DevelopersLayout.astro`).

- **P-M6 — 404 on `/@handle/bad-prompt` applies prompt-page `h-dvh overflow-hidden` and `"Your response is private."` footer**
  - **Location:** `apps/public/src/components/layout/PublicShell.tsx` (lines 43,50,78-84)
  - **Root cause:** `isPromptPage` is inferred from URL segment count (`segments.length >= 2`), so a 404 on a 2-segment prompt path locks viewport height and displays the capture footer; `/account` similarly triggers the creator-profile footer.
  - **Fix:** Pass an explicit `variant?: 'prompt' | 'profile' | 'utility'` prop from `PublicShellLayout.astro`.

- **P-M7 — `ClientProviders` `ErrorBoundary` does not cover page islands**
  - **Location:** `apps/public/src/layouts/PublicShellLayout.astro:20-24`, `apps/public/src/components/layout/ClientProviders.tsx:19-43`
  - **Root cause:** Astro `client:load` creates isolated React roots, so `ErrorBoundary` inside `ClientProviders` cannot catch runtime errors thrown inside `PublicPrompt`, `PublicProfile`, `OrgPublicProfile`, or `MyReplies`.
  - **Fix:** Wrap each top-level capture island in `<ErrorBoundary>` directly.

- **P-M8 — `MyReplies` (`/account`) lacks loading/deletion announcements, focus restoration, and disambiguated row labels**
  - **Location:** `apps/public/src/components/public/MyReplies.tsx` (lines 48,109,157,177-186)
  - **Fix:** Wrap loaders in `role="status"`, announce `"Reply deleted."` in a polite live region, move focus to the next row or list heading after deletion, add date-specific `aria-label`s to each `"Delete"` button and `<audio>`, and wrap in `<MotionConfig reducedMotion="user">`.

- **P-M9 — Mobile touch targets below 44×44px on capture & marketing controls** *(Confirmed live: 4–18 undersized targets per route on `390×844`)*
  - **Location:** `PublicPrompt.tsx:645-664` (byline `<a>` ~24px), `AuthGate.tsx:263,367,455` (~16px), `OtpInput.tsx:201,218` (~16px), `index.astro:75,121-122`, `atproto.astro:35,93`, `help/[slug].astro:27` (~14px).
  - **Fix:** Add `min-h-11 inline-flex items-center` (with negative vertical margin where needed to preserve visual rhythm).

### Low

- **P-L1 — Copy & Voice drift (`docs/voice.md` & factual contradictions):**
  - `apps/public/src/copy/helpCopy.ts:196` claims *"A public Vox Pop API is planned"* (contradicts live `/developers` preview API).
  - `apps/public/src/pages/terms.astro:29` uses *"engagement platform"* and *"content creators"* (violates `docs/voice.md § 3`) and omits AT Protocol verification.
  - `apps/public/src/pages/terms.astro:38` instructs users to email support to remove a reply, contradicting self-serve `/account` deletion at line 63.
  - `apps/public/public/manifest.json:4` uses *"creators"*.
- **P-L2 — Redundant logo alt text & unlabeled decorative icons:** `SiteHeader.tsx:127-134` sets `alt="Vox Pop Logo"` next to `<span>Vox Pop</span>` (announces *"Vox Pop Logo Vox Pop"* → set `alt=""`). Add `aria-hidden="true"` to decorative icons in `PublicPrompt.tsx:479,481`, `EditorialPromptCard.tsx:86`, `AuthGate.tsx:232,234,315,422,498`, `OtpInput.tsx:175`, `FaqList.astro:25`, `help/[slug].astro:28`.
- **P-L3 — Safari double disclosure arrow:** `apps/public/src/components/features/landing/FaqList.astro:22` needs `[&::-webkit-details-marker]:hidden` on `<summary>`.
- **P-L4 — `AuthGate` loading buttons omit `isLoading`:** `AuthGate.tsx:309-317,417-424` disable the primary coral button while in flight without `isLoading`, turning it muted grey.

---

## `apps/web` Findings

### High

- **W-H1 — Nested interactive controls on every Inbox and Prompts list row** *(Confirmed live: axe `nested-interactive` serious)*
  - **Location:** `apps/web/src/components/layout/DashboardListRow.tsx:61-94` (used by `ReplyListItem.tsx` and `PromptListPanel.tsx`)
  - **Root cause:** `DashboardListRow` wraps the entire row in `<div role="button" tabindex="0">`, while nesting interactive `<button>` children inside it (inline audio Play button and `ReplyListItemMenu` / `PromptActionMenu` trigger). Per ARIA, `role="button"` has `children presentational: true`, so screen readers suppress or flatten nested interactive descendants.
  - **Fix:** Replace the outer `role="button"` container with a stretched-link / overlay-button pattern (a non-interactive `<div>` or `<li>` row containing a primary `<button>` with `after:absolute after:inset-0` for row selection, and sibling `relative z-10` Play and Menu `<button>`s).

- **W-H2 — Active sidebar nav item fails WCAG AA color contrast (4.14:1)** *(Confirmed live: axe `color-contrast` serious)*
  - **Location:** `apps/web/src/components/layout/AppSidebar.tsx` (lines 75,92)
  - **Root cause:** The active sidebar tab applies `bg-primary/10 text-primary` (`#d13610` on `#f7e8e3` at `14px` regular/medium weight). While `--primary` clears 4.5:1 on the neutral card/background ground, compositing it over a 10% coral tint drops contrast to **4.14:1** (fails WCAG AA 4.5:1).
  - **Fix:** Use `bg-accent/15 text-foreground font-semibold` (or `bg-muted text-foreground` with a `3px` `bg-primary` left indicator bar, matching `DashboardListRow` and `#1128`'s menu-highlight pattern), or darken active text on the tint.

- **W-H3 — `DialogContent` has no `max-h` or `overflow-y-auto`, clipping tall modals like `SharePromptDialog`**
  - **Location:** `packages/ui/src/components/ui/dialog.tsx:38`, `apps/web/src/components/features/dashboard/SharePromptDialog.tsx:105`
  - **Root cause:** `DialogContent` is fixed-centered (`top-[50%] -translate-y-1/2`) with no max-height or scroll container. When `SharePromptDialog` renders Public Link + Embed Code + `ShareVideoSection` (including a 313px-tall portrait `<video>` player and 5 action buttons), the dialog exceeds viewport height on phones and 720p laptops, pushing the Close button and bottom actions off-screen with no way to scroll.
  - **Fix:** Add `max-h-[calc(100dvh-2rem)] overflow-y-auto` to `DialogContent` in `packages/ui/src/components/ui/dialog.tsx:38`.

- **W-H4 — Onboarding Step 2 `"Back"` button submits the form**
  - **Location:** `apps/web/src/components/features/onboarding/OnboardingFlow.tsx:129-131`
  - **Root cause:** Inside `<motion.form onSubmit={handleProfileSubmit}>`, `<Button variant="ghost" onClick={() => setStep('identity')} className="w-full">Back</Button>` omits `type="button"`. In HTML, `<button>` inside `<form>` defaults to `type="submit"`, so clicking `"Back"` triggers `handleProfileSubmit` at the same time it switches back to Step 1.
  - **Fix:** Add `type="button"` to the `"Back"` button.

- **W-H5 — `ProfileSettings` omits `<label htmlFor>` associations and silently drops per-row link validation errors**
  - **Location:** `apps/web/src/components/features/user/settings/ProfileSettings.tsx:248-348`
  - **Root cause:**
    1. `<Field label="Display name">`, `<Field label="Bio">`, and `<Field label="Website">` omit `htmlFor` and `id` on their inputs (only `Handle` wires `htmlFor="settings-handle"`), leaving three primary profile fields without programmatic labels (WCAG 1.3.1 / 4.1.2).
    2. In the `Links` field array (`lines 325-348`), each row's `Label` and `URL` inputs have no `aria-label` (placeholders only), and only `errors.links?.root?.message` is rendered — per-item errors (`errors.links?.[index]?.label` / `errors.links?.[index]?.url`) are never displayed, so an invalid link URL blocks form submission with zero visible feedback.
  - **Fix:** Wire `htmlFor`/`id` on Display name, Bio, and Website; add `aria-label={`Link ${index + 1} label`}` / `aria-label={`Link ${index + 1} URL`}` and render per-row validation errors with `role="alert"`.

- **W-H6 — `AccountSettings` phone/OTP linking lacks labels, `one-time-code` autofill, Enter-to-submit, and `role="alert"`**
  - **Location:** `apps/web/src/components/features/user/settings/AccountSettings.tsx` (lines 331,362,364-427)
  - **Root cause:** The phone `<Input type="tel">` (`:368`) and OTP `<Input type="text">` (`:399`) have no `<label>` or `aria-label`; the OTP input omits `autoComplete="one-time-code"`; neither step is wrapped in `<form onSubmit>` (pressing Enter does nothing); and `linkError` (`:331, :362`) omits `role="alert"`.
  - **Fix:** Add explicit labels, `autoComplete="one-time-code"`, `<form onSubmit>` wrappers with `type="submit"`, and `role="alert"` on error blocks.

### Medium

- **W-M1 — Login page focus tug-of-war: `<h1>` steals focus away from `<input autoFocus />` on mount** *(Confirmed live: `activeElement` is `H1 "Sign in"`, not `INPUT`)*
  - **Location:** `apps/web/src/components/features/user/BlueskyLoginWidget.tsx` (lines 176-178,450)
  - **Root cause:** `SignInForm` puts `autoFocus` on the handle input (`:450`), but `BlueskyLoginWidget`'s `useEffect` immediately calls `headingRef.current.focus()` (`:177`), stealing focus onto `<h1 tabIndex={-1}>`. A keyboard user who lands on `/login` and starts typing their handle types into nothing.
  - **Fix:** Remove the `headingRef` focus-on-mount effect (Next.js route announcements / skip link handle orientation) so `autoFocus` on the handle input actually works — or remove `autoFocus` if heading focus is strictly desired.

- **W-M2 — Zero `<h1>` headings on the entire Creator Dashboard and all 5 top-level `/admin` pages** *(Confirmed live: `h1Count: 0` on Inbox, Prompts, Relationships)*
  - **Location:** `apps/web/src/components/layout/PanelHeader.tsx:77`; `apps/web/src/app/(admin)/admin/{page,users/page,content/page,ops/page,audit/page}.tsx`
  - **Root cause:** `PanelHeader` renders the panel title as a `<span>` rather than a heading element, and none of the 5 top-level admin routes renders an `<h1>` (only the 2 detail routes do).
  - **Fix:** Add a `headingLevel?: 'h1' | 'h2' | 'span'` prop to `PanelHeader` (defaulting the active tab's primary list panel to `h1` and detail panel to `h2`), and add an `<h1>` to each top-level `/admin` screen.

- **W-M3 — `AdminChrome` navigation has no active-route indicator (`aria-current="page"`) and no `<nav aria-label>`**
  - **Location:** `apps/web/src/components/features/admin/AdminChrome.tsx:71-87`
  - **Root cause:** Because `AdminChrome` is a Server Component and renders static links, all 5 nav links (`Overview`, `Users`, `Content`, `Ops`, `Audit`) look identically muted on every page and expose no `aria-current="page"`.
  - **Fix:** Extract the `<nav aria-label="Admin">` bar into a tiny `'use client'` `AdminNav` component using `usePathname()` to highlight the active route and set `aria-current="page"`.

- **W-M4 — Creator-facing submit buttons ignore `Button`'s `isLoading` prop, turning primary CTAs muted grey while in flight**
  - **Location:** `CreatePromptForm.tsx:462-476`, `ProfileSettings.tsx:384-392`, `AccountSettings.tsx:379,410,503`, `ApiKeysPanel.tsx:155-157`, `OnboardingFlow.tsx:85-92,126-128`, `BlueskyLoginWidget.tsx:491-496`
  - **Root cause:** The Nov 2026 audit (`#1128`) introduced `FILLED_DISABLED` (muted grey) for disabled buttons and fixed `isLoading` on `@vox-pop/ui`'s `Button` so loading states keep the active coral fill and `aria-busy`. Only `admin/` adopted `isLoading`; all creator forms still pass `disabled={isLoading}` without `isLoading`, and `OnboardingFlow` / `ApiKeysPanel` replace button text with an unlabeled `<Loader2 />`.
  - **Fix:** Pass `isLoading={...}` to `<Button>` on all form submit buttons and keep descriptive loading text (e.g., `"Saving…"`, `"Creating…"`).

- **W-M5 — `CreatePromptForm` title validation ignores `.trim()`, allowing whitespace-only strings to silently disable Publish**
  - **Location:** `apps/web/src/components/features/prompt/CreatePromptForm.tsx` (lines 196,402,412,414)
  - **Root cause:** `canSubmit` checks `title.trim().length >= 3`, while the error message, destructive border, and `aria-invalid` check `title.length > 0 && title.length < 3`. Entering `"   "` disables Publish with zero error message.
  - **Fix:** Check `title.trim().length < 3` (when `title.length > 0`) in all three places.

- **W-M6 — `ShareVideoSection` renders caption-request errors in muted helper styling instead of `text-destructive` + `role="alert"`**
  - **Location:** `apps/web/src/components/features/dashboard/ShareVideoSection.tsx:619-636`
  - **Root cause:** `captionRequest.kind === 'error'` is multiplexed into the neutral `text-muted-foreground` `role="status"` paragraph rather than rendered as a destructive `role="alert"` like `state.kind === 'error'` (`:638`).
  - **Fix:** Render `captionRequest.kind === 'error'` in a `text-destructive` `role="alert"` block.

- **W-M7 — Missing skip-to-main-content link on Dashboard, Focus, and Admin layouts, and unlabeled `<nav>` in `AppSidebar`**
  - **Location:** `apps/web/src/components/layout/AppSidebar.tsx:47`, `apps/web/src/app/(dashboard)/layout.tsx`, `apps/web/src/app/(focus)/layout.tsx`, `apps/web/src/components/features/admin/AdminChrome.tsx:71`
  - **Root cause:** `AuthPageLayout.tsx` implements a proper skip link (`Skip to main content` → `#main-content` with `tabIndex={-1}`), but the main authenticated layouts do not.
  - **Fix:** Add the same skip link to Dashboard, Focus, and Admin layouts, and add `aria-label="Primary"` to `AppSidebar`'s `<nav>`.

- **W-M8 — `ApiKeysPanel` uses native `window.confirm` and drops contrast on revoked keys (`opacity-60`)**
  - **Location:** `apps/web/src/components/features/user/settings/ApiKeysPanel.tsx` (lines 100,165)
  - **Root cause:** `ApiKeysPanel` is the only file in `apps/web` or `apps/public` using blocking `window.confirm` (right beside `AccountSettings`'s Radix `Dialog`). Revoked rows apply `opacity-60` to the whole `<li>`, dropping `text-muted-foreground` metadata below 4.5:1 AA contrast.
  - **Fix:** Replace `window.confirm` with a Radix `Dialog` confirmation, and style revoked keys with a `StatusBadge` / `line-through` rather than `opacity-60`.

- **W-M9 — `OnboardingFlow` ignores `prefers-reduced-motion`**
  - **Location:** `apps/web/src/components/features/onboarding/OnboardingFlow.tsx` (lines 69-71,100-102)
  - **Root cause:** Step transitions animate horizontal `x: 20 → 0 → -20` without `useReducedMotion()` (unlike `CreatePromptForm.tsx:192`).
  - **Fix:** Gate `x` translation on `useReducedMotion()`.

### Low

- **W-L1 — `BlueskyLoginWidget` typeahead highlight & footer link sizing:**
  - `BlueskyLoginWidget.tsx:477` highlights active typeahead options with `bg-muted` instead of `bg-accent/15` (the `#1128` design-system standard for menus/lists).
  - `BlueskyLoginWidget.tsx:336,343` sets footer links (`"Create one on Bluesky"`, `"Why sign-in works this way"`) at `text-2xs` (10px) with ~14px touch height. Bump to `text-xs` with comfortable tap padding.
- **W-L2 — `SharePromptDialog` embed copy button touch target:** `SharePromptDialog.tsx:170` uses `h-8 w-8` (32×32px) on the copy embed icon button; bump to `h-10 w-10` (or `min-h-11 min-w-11` on coarse pointers).
- **W-L3 — Native checkboxes use `border-border` instead of `border-input`:** `CreatePromptForm.tsx:446` and `ProfileSettings.tsx:365`.

---

## Verified Clean (Checked, Zero Issues)

- **Horizontal overflow:** `0px` horizontal overflow across all 22 audited routes at both `1280×800` and `390×844`.
- **Design-token lockstep & static lint:** `@vox-pop/design-tokens` lockstep (5/5) + spec-header (1/1) tests pass; `oxlint` passes with 0 warnings / 0 errors across 1,299 files.
- **`apps/public` cross-origin links, SEO & true 404s:** All `/login`, `/dashboard`, and `/settings/*` links correctly use `APP_CONFIG.INBOX_BASE_URL`; `/@handle` and `/@handle/bad-prompt` return true HTTP 404s; `sitemap.xml.ts`, `robots.txt.ts`, and `og/*.png.ts` are clean.
- **`apps/public` capture live regions (`brand-ui`):** `ReplyDot`, `MergedDotSuccess`, `PublicPrompt`, and `Notice` properly announce recording/sending/sent states.
- **`apps/public` `.register-marketing` discipline:** Marketing pages cleanly apply `register="marketing"`, `rounded-plate`, and `font-mono` meta rules without ornamental dots.

---

## Sequenced Remediation Plan

### Batch 1 — Now (High-severity a11y, broken mechanics & live axe failures)
1. Fix `DashboardListRow` nested interactive controls (`W-H1`) and `AppSidebar` active contrast (`W-H2`).
2. Add `max-h-[calc(100dvh-2rem)] overflow-y-auto` to `@vox-pop/ui` `DialogContent` (`W-H3`).
3. Add `type="button"` to Onboarding `"Back"` button (`W-H4`) and fix `ProfileSettings` labels + per-row link errors (`W-H5`) and `AccountSettings` phone/OTP form a11y (`W-H6`).
4. Fix `apps/public` mobile `"Sign in"` accessible name (`P-H1`), `<vox-pop-prompt>` `iframe` `title` (`P-H2`), `AuthGate` phone label/form + `role="alert"` (`P-H3`, `P-H4`), dark-mode `.dark` script (`P-H6`), and `PublicPageHeaderAction` island auth state (`P-H5`).

### Batch 2 — Next (Medium usability, landmarks, contrast & consistency)
1. Fix `PublicShell` `text-muted-foreground/50` contrast (`P-M1`), `/developers` `<pre tabindex="0">` (`P-M2`), `AuthGate` `border-input` (`P-M3`), legal page `prose` spacing (`P-M5`), 404/account `PublicShell` variant (`P-M6`), and island `ErrorBoundary`s (`P-M7`).
2. Fix `BlueskyLoginWidget` focus tug-of-war (`W-M1`), add `<h1>` to Dashboard `PanelHeader` & top-level `/admin` pages (`W-M2`), add `AdminChrome` active-route indicator (`W-M3`), adopt `Button` `isLoading` across creator forms (`W-M4`), fix `CreatePromptForm` `.trim()` check (`W-M5`), and add skip links (`P-M4`, `W-M7`).
3. Improve `MyReplies` deletion focus/a11y (`P-M8`), `ApiKeysPanel` Radix Dialog + revoked styling (`W-M8`), `ShareVideoSection` caption error alert (`W-M6`), `OnboardingFlow` reduced motion (`W-M9`), and mobile touch targets (`P-M9`).

### Batch 3 — When convenient (Low polish & copy)
1. Reconcile stale copy in `helpCopy.ts`, `terms.astro`, and `manifest.json` (`P-L1`).
2. Clean up `SiteHeader` logo `alt=""`, decorative icon `aria-hidden`, Safari `<details>` marker, and minor hover/touch polish (`P-L2`–`P-L4`, `W-L1`–`W-L3`).
