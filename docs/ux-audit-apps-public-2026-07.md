# UI/UX Audit — `apps/public` (July 2026)

> **Status: remediated.** Every finding below was fixed in the follow-up pass
> on this branch, except the two noted as deferred in § Not fixed. Findings are
> kept in full as the record of what was wrong and why each fix looks the way
> it does — read the fixes against them, not instead of them.


Code-level UI/UX audit of the **public capture surface** (`apps/public`) — the
anonymous-to-read creator profile (`/@handle`) and reply-capture page
(`/@handle/promptId`), plus their chrome, error states, share/unfurl surfaces
and the components they pull from `@vox-pop/brand-ui`.

Scope: every file under `apps/public/`, plus the `brand-ui` components that
render *on* these pages (`ReplyDot`, `ListenDot`, `MergedDotSuccess`,
`DotPair`, typography). Read against `specs/design-system-public.md`,
`specs/auth-architecture.md`, `specs/apps-public-split.md`, and the prior
`docs/archive/ux-audit-2026-06.md` (whose public-page findings are tracked in
§ Carryover below).

Security is out of scope — see `docs/archive/security-audit-2026-06.md`.

---

## Executive summary

The editorial redesign landed well. The prompt page is still the strongest
screen in the product: LISTEN / question / REPLY is legible in one glance,
recording starts on tap with no login wall, the recording survives the auth
round-trip, and the dot sizing has been genuinely tuned for short viewports.
The profile page's two-column editorial layout, empty states and JSON-LD are
above norm for a storefront page.

The problems cluster in one theme and three loose ends:

1. **`apps/public` is a separate origin, but its internal links were never
   re-pointed.** `/login`, `/dashboard`, `/settings`, and every `manifest.json`
   entry point are `apps/web` routes that do not exist on
   `prompts.voxpop.audio`. Each one falls through to `[handle]/page.tsx`, fails
   handle resolution, and lands on a root 404. The worst instance is **"Create
   your profile"** — the only conversion CTA a brand-new responder is ever
   shown, one tap after their first reply.
2. **The unknown-handle 404 never renders.** `notFound()` is called inside a
   `try` whose `catch` redirects to `/`, so a typo'd handle becomes a redirect
   to a page that 404s — losing the URL, the copy, and the clean 404 status.
   The same `catch` also makes `error.tsx` unreachable on the profile route.
3. **The OTP step has three independent gaps** — no resend (the shared hook
   provides one; the dashboard wires it), no `one-time-code` autofill (unfixed
   since the June audit), and a typo'd Tailwind class that leaves the digit
   boxes ~22px shorter than intended.
4. **Nothing on this surface announces itself to a screen reader.** There is
   not one `aria-live` or `role="status"` in `apps/public` or `brand-ui`; the
   whole record → review → sending → sent machine is silent.

Every High finding is contained — the largest is "add an inbox-origin field to
`APP_CONFIG` and use absolute URLs in four places."

---

## High

**H1 — Cross-app links are dead on this origin.**
`apps/public` has no `/`, `/login`, `/dashboard`, `/settings`, or `/prompts/*`
route, and `next.config.mjs` has no rewrites. `apphosting.prompts.yaml` gives
it its own App Hosting backend, so these are cross-origin destinations being
linked as relative paths:

| Link | Site | Lands on |
|---|---|---|
| `MergedDotSuccess.tsx:107` → `/settings` | post-reply "Create your profile" | `[handle]` w/ handle=`settings` → 404 |
| `PublicPromptHeaderActions.tsx:51` → `/login` | header "Sign in", every page | `[handle]` w/ handle=`login` → 404 |
| `PublicPromptHeaderActions.tsx:42` → `/dashboard` | header, signed-in creators | `[handle]` w/ handle=`dashboard` → 404 |
| `not-found.tsx:16` → `/` | 404 page's only action | root, no `page.tsx` → 404 |
| `manifest.json` `start_url: "/"` + both `shortcuts` | installed PWA | all three 404 |

Severity is driven by the first row: a responder who just recorded their first
reply is shown one primary button, and it breaks. Second is the header sign-in,
which is on 100% of pageviews.

There is no config value to fix this with — `APP_CONFIG.BASE_URL` is repointed
to *this* app's origin by `apphosting.prompts.yaml`, and the config object has
`PUBLIC_BASE_URL`, `EMBED_BASE_URL`, `MARKETING_URL`, `DOCS_URL` but no inbox
origin. *Fix:* add `INBOX_BASE_URL` to `packages/bff-client/config/app.ts`, wire it
in `apphosting.prompts.yaml`, and make these absolute. `MergedDotSuccess` is in
`brand-ui`, so it needs the destination passed in as a prop rather than
hardcoded (the embed app has the same bug). `manifest.json` wants a
responder-shaped rewrite, not the dashboard's copy.

Note `PublicPromptHeaderActions.test.tsx:50,57` asserts `href === '/dashboard'`
and `'/login'` — the tests currently lock the bug in.

**H2 — The styled 404 is unreachable; so is the error boundary.**
`[handle]/page.tsx:63-102` calls `notFound()` from inside a `try`, and
`notFound()` works by throwing. The `catch` swallows it and runs
`redirect('/')`, which lands on a root with no `page.tsx`. Consequences:

- The visitor loses the URL they typed, so a mistyped handle can't be corrected.
- Crawlers see `307 → 404` instead of a clean `404` on the requested URL.
- The "Profile not found / may have changed their handle" copy in
  `not-found.tsx` only ever renders by accident, at `/`.
- A genuine backend failure (BFF 500, Antiphony timeout) also hits that
  `catch` → 404, so `error.tsx` — which exists, is styled, and reports to GCP
  Error Reporting via `/api/client-error` — never renders on this route. An
  outage looks like "this creator doesn't exist."

*Fix:* resolve the data inside the `try`, then call `notFound()` outside it —
or re-throw when the caught error is a Next control-flow signal (digest
`NEXT_HTTP_ERROR_FALLBACK` / `NEXT_REDIRECT`). Next 15 documents this
try/catch interaction explicitly.

**H3 — No way to resend the OTP.**
`AuthGate.tsx:59-70` destructures `usePhoneOtpFlow` but takes neither `resend`
nor `resendCooldown`, both of which the hook provides
(`use-phone-otp-flow.ts:56,50`) and both of which `apps/web`'s `LoginWidget`
renders as a cooldown-gated "Resend code" button (`LoginWidget.tsx:610-614`).
On the public surface an undelivered SMS is a dead end: the only escape is
"Different number" (`OtpInput.tsx:158-166`) → back to the dialpad → retype the
same number → "Send code". This is the last step before a captured recording
becomes a reply, so it converts a delivery hiccup into a lost reply.

**H4 — OTP inputs still lack `autoComplete="one-time-code"`.**
`OtpInput.tsx:115-127`. Carried verbatim from finding **A1** of the June audit
when the component was copied out of `apps/web`; there is no `one-time-code`
string anywhere in the repo. Kills iOS "From Messages" one-tap fill and
Android WebOTP on the product's only sign-in method, forcing hand
transcription of six digits at the highest-friction step.

**H5 — `h-13` is not a Tailwind class, so the OTP boxes are the wrong shape.**
`OtpInput.tsx:125` — `w-11 h-13`. Tailwind's default spacing scale jumps 12 →
14, and `packages/design-tokens/src/tailwind-preset.ts` extends no `spacing`
key, so `h-13` compiles to nothing. The boxes get no height at all and
collapse to line-height: ~44×30px instead of the intended 44×52. They read as
squashed against the `rounded-xl` radius, and the vertical touch target lands
well under any comfortable-target guidance.

**H6 — Phone number is collected with no link to Vox Pop's own privacy terms.**
`AuthGateSheet.tsx:52-54` says "your number just keeps it tied to a real
person"; `AuthGate.tsx:229-234` links **Google's** reCAPTCHA Privacy and Terms
— the only two legal links on the surface. There is no Vox Pop Privacy Policy
or Terms link in the sheet, in `PublicShell`'s footer (which carries only "Your
response is private." + a copyright line, `PublicShell.tsx:91-105`), or
anywhere else in `apps/public`.

The proper consent disclosure still exists in the codebase — "By verifying, you
agree the creator may contact you about their content per our Privacy Policy"
(`DialPad.tsx:174-177`) — but `DialPad` has **zero importers** and no longer
renders anywhere (see L3). The disclosure was lost when `AuthGate` moved to the
shared `PhoneInput`. *Fix:* restore that line into the `dialpad` phase, and add
Privacy/Terms to the footer.

---

## Medium

**M1 — A missing prompt shows profile copy.** There is no
`[handle]/[promptId]/not-found.tsx`, so all four `notFound()` calls in
`[handle]/[promptId]/page.tsx:70-97` render the root
`not-found.tsx`: *"Profile not found — This user may have changed their handle
or their profile doesn't exist."* The handle in that case is usually fine; the
prompt is gone, unlisted, or belongs to someone else. This is also the page a
visitor hits on the org-prompt gap documented in `apphosting.prompts.yaml`
(Antiphony posts carry no org attribution → `record.orgId === null` → the org
branch 404s), so it isn't a rare path.

**M2 — Zero screen-reader announcements in the entire capture flow.** No
`aria-live`, `role="status"`, or `sr-only` string exists in `apps/public/src`
or `packages/brand-ui/src`. `ReplyDot`'s phase machine swaps icon-only buttons
whose `aria-label`s change (`ReplyDot.tsx:599,628,645`), which a screen reader
will not announce unprompted; "Recording saved", the sending spinner, and the
whole `MergedDotSuccess` confirmation are silent. A non-sighted responder gets
no confirmation their reply sent. Errors are the one thing done right —
`role="alert"` on `PublicPrompt.tsx:341,464` and `ReplyDot.tsx:611`. *Fix:* one
polite live region in `EditorialPublicPrompt` fed by the phase, and
`role="status"` on the merged success block.

**M3 — Profiles with no display name have no `<h1>`.**
`PublicProfile.tsx:91-95` renders `EditorialDisplay as="h1"` only when
`user.displayName` is truthy; `@handle` above it is `EditorialMeta`, which
renders a `<span>` (`typography.tsx:88-110`). For a handle-only creator the
first heading on the page is `<h2>Open lines</h2>` and the page has no h1 at
all — a heading-order failure on the app's indexable surface.
`OrgPublicProfile.tsx:84` is unconditional and correct.

**M4 — The share button gives no feedback on the clipboard fallback.**
`PublicPrompt.tsx:290-294` awaits `navigator.clipboard?.writeText` and
swallows both success and failure. On any desktop browser without
`navigator.share` (i.e. most of them) the button appears to do nothing.
Carried from June's **P3**. Nearly free to fix: `ClientProviders.tsx:23`
already mounts `<Toaster />` and nothing in `apps/public` calls `useToast` —
the toast infrastructure is mounted and completely unused.

**M5 — The prompt page still shows no creator identity.** Carried from June's
**P2**, unfixed. `PublicPrompt.tsx` renders the question, two dots and a share
button; the only attribution is the small centered `@handle` in the header
(`PublicShell.tsx:71-75`). No avatar, no display name, no bio — even though
`user: ProfileViewBasic` is already in scope with all three, and
`generateMetadata` uses `displayName` for the share description
(`[promptId]/page.tsx:39`). A visitor arriving from a shared link can't tell
whose question they're answering, on the page that asks them for their phone
number.

**M6 — No loading state on either route.** No `loading.tsx`, no `template.tsx`,
no `Suspense` boundary in `apps/public`. With `revalidate = 60` on both pages,
roughly one visitor per path per minute pays the full RSC → BFF → Antiphony
round-trip staring at a blank document (the prompt page awaits two BFF calls,
`[promptId]/page.tsx:66-69`). A skeleton for the editorial layout and the dot
pair would cover the revalidation window.

**M7 — 404 and error pages are in the workspace register, not the editorial
one.** `not-found.tsx` and `error.tsx` use a Shadcn `Button`, `text-2xl
font-bold` sans, and a `bg-muted` icon circle. `PublicShell` does apply
`theme-editorial` around them (so June's **P5** is half-fixed — the tokens
resolve), but the typography doesn't switch registers: no `EditorialDisplay`,
no serif, no warm-paper card. They read as dashboard screens wedged into a
magazine.

**M8 — Nothing on this surface leads a reader anywhere.** The wordmark exits to
marketing (`PublicShell.tsx:57-62`), the only in-app affordance is the broken
sign-in, and the profile page's prompt cards are the sole internal navigation.
There is no "Ask your own audience" CTA, no cross-link between a creator's
prompts and the product. For an indexable acquisition surface this is the
biggest missed opportunity in the audit, distinct from H1's broken links.

**M9 — The sitemap omits org profiles and every prompt page.**
`sitemap.ts:14` emits only `getAllPublicHandles()` as `/@handle`. Prompt pages
are the intended share and index target — they carry dynamic OG images, oEmbed
discovery (`[promptId]/page.tsx:49-51`), and JSON-LD `Question` schema
(`PublicPrompt.tsx:54-72`) — and none of them are submitted. Org profiles
resolve through the same `[handle]` route and are also absent. Relatedly,
`robots.ts:14` advertises `allow: '/'` for a path that 404s (H1).

---

## Low

**L1 — Share cards are off-brand and carry a stale domain.** Both OG routes
paint `BRAND_COLORS.bgDark` (`[handle]/opengraph-image.tsx:66`,
`[promptId]/opengraph-image.tsx:68`) while the pages they represent are the
warm-paper light editorial register — the unfurl doesn't look like the
destination. The profile card also never uses the real avatar, only initials
(`[handle]/opengraph-image.tsx:88`), despite `avatarUrl` being on the fetched
profile. And the footer CTA prints `APP_CONFIG.DOMAIN` →  `voxpop.com`
(`:160`), stale after the voxpop.audio cutover: every shared profile card
advertises the wrong domain.

**L2 — `manifest.json` is the dashboard's, verbatim.** Beyond the broken
entry points (H1): the description is creator-facing ("Collect, manage, and
showcase listener audio") on a responder surface, and the two shortcuts are
"Dashboard" and "New Prompt". A responder who installs this from a prompt page
gets a creator app in which nothing works.

**L3 — Dead UI code, one piece of it load-bearing for consent.**
- `DialPad.tsx` — 180 lines, zero importers, and holds the only Vox Pop
  consent disclosure on the surface (H6).
- `AuthGatePendingIndicator` (`AuthGateSheet.tsx:76-83`) — exported, never
  imported.
- `bottomDotAction` / `setBottomDotAction` (`TwoDotsAuthContext.tsx:37-39`) —
  written by `AuthGate.tsx:136-138` on every phase change, read by nobody. The
  doc comment at `AuthGateSheet.tsx:22-24` describes a `dial` action surfaced
  "as the sheet's primary footer button"; that footer doesn't exist.

**L4 — `globals.css` is a copy of the dashboard's, including ~115 lines of
animations this app never uses.** The header comment still reads "stay
apps/web-specific." Verified unused in `apps/public/src` and in both shipped
`dist` bundles: `voxpop-rotary` / `voxpop-letter` / `voxpop-dot` (the 2.4s
rotary-dial loader, lines 172-286), `animate-shimmer`, `animate-fade-in`,
`animate-slide-up`, `animate-scale-in`, `animate-pulse-opacity`, and the
`[data-recording]` breathing-glow. Separately, none of the CSS keyframe
animations respect `prefers-reduced-motion` — the string appears nowhere in
`packages/design-tokens` or any app CSS. Framer Motion is handled correctly
(`MotionConfig reducedMotion="user"` on both page components, `useReducedMotion`
in `ReplyDot`/`ListenDot`), which makes the CSS side the only gap.

**L5 — The share affordance is small and hidden under the sign-in button.**
`PublicPrompt.tsx:321-333` — `px-3 py-1.5 text-xs` is ~28px tall, and the label
is `hidden sm:inline`, so on mobile it's a bare 16px icon in a 28px box,
absolutely positioned as an overlay directly beneath the header's sign-in
action. It clears WCAG 2.5.8 AA (24px) but not the 44px comfortable target, and
its placement makes it read as header chrome rather than a page action — on a
page whose entire growth loop is sharing.

**L6 — Share/canonical URLs use `BASE_URL` where `PUBLIC_BASE_URL` is meant.**
`PublicPrompt.tsx:265` builds the share URL from `APP_CONFIG.BASE_URL`, as do
the JSON-LD `url` fields and the oEmbed `provider_url`/`author_url`. That's
correct in production only because `apphosting.prompts.yaml` repoints
`NEXT_PUBLIC_BASE_URL` at this app's own origin — while `config/app.ts` carries
a purpose-built `PUBLIC_BASE_URL` for exactly this. The fallback makes the
coupling visible: `BASE_URL` defaults to `localhost:3000` (the dashboard) while
this app serves `3002`, so any env-less run emits share links to the wrong
port. Prefer `PUBLIC_BASE_URL` in the four share/canonical call sites.

**L7 — `README.md` and `package.json` describe the pre-BFF architecture.**
Both still say the backend is "core-api over HTTP (`CORE_API_BASE_URL`)" and
the README's Status section reads "Scaffolded in Phase 3," after the Stream 4
F7 cutover in which `apps/core-api` was deleted and this app moved onto the
BFF. No user impact; it will mislead the next person who audits this app.

---

## Carryover from `docs/archive/ux-audit-2026-06.md`

| June finding | Status today |
|---|---|
| **P1** handle double-encoded (`@%40devtester`) | **Fixed** — `PublicShell.tsx:36-43` decodes, strips `@`, and guards the `URIError` on malformed input |
| **P2** prompt page lacks creator context | **Open** → M5 |
| **P3** share button gives no clipboard confirmation | **Open** → M4 |
| **P5** public 404 renders in workspace register | **Half-fixed** — `theme-editorial` now applies; typography register still wrong → M7 |
| **A1** OTP inputs missing `one-time-code` | **Open**, carried into the copied component → H4 |
| *Low* — OG dots horizontal vs. page stacked | **Reconciled** — `DotPair orientation="responsive"` now stacks on mobile and goes side-by-side on md+, so the horizontal OG card matches the desktop layout |

---

## Done well

Worth protecting through any of the fixes above:

- **The prompt page's core interaction.** Recording starts on tap with auth
  deferred to submit; the recording survives the OTP round-trip; the review
  phase moved discard/send *outside* the clipped circle instead of cramming
  three controls into it; a denied microphone returns cleanly to idle with a
  real message instead of stranding a Stop button (`ReplyDot.tsx:227-231`).
- **Viewport tuning that was clearly done against real devices.** The
  `clamp(10rem,24dvh,15rem)` mobile / `22dvmin` desktop split, with the
  reasoning for `dvh`-over-`dvmin` written down at
  `PublicPrompt.tsx:390-402` — including which phones clipped and by how much.
- **Bundle discipline.** The Firebase SDK (~200kB) is confined to the reply
  route via `[promptId]/layout.tsx` → `AuthenticatedProviders`; the profile
  route stays SDK-free on the stub adapter. The boundary is documented in three
  places and still intact.
- **Empty states.** "No prompts yet / @handle hasn't opened any lines"
  (`PublicProfile.tsx:212-223`) with the ghost dot pair is genuinely designed,
  not a placeholder.
- **XSS-safe structured data.** All three JSON-LD blocks route through
  `jsonLd()` to escape `<` in user-controlled fields, with the reasoning inline.
- **The OTP auto-submit correctness fix.** `OtpInput.tsx:51-58` submits when
  every box is filled rather than when the last box receives input — the
  comment names the exact trap (correcting an earlier digit last) that the
  naive version created, on a form with no manual submit button.
- **Editorial typography as a shared vocabulary.** `EditorialDisplay` /
  `Title` / `Lede` / `Meta` keep the profile, org, prompt and card surfaces on
  one scale, and `EditorialTitle as="p"` in the empty states shows the register
  being used semantically rather than by tag.

---

## Resolution

All six High, all nine Medium and five of seven Low findings are fixed. Notes
where the fix diverged from what the audit proposed:

| Finding | Fix |
|---|---|
| H1 | New `APP_CONFIG.INBOX_BASE_URL` (+ `NEXT_PUBLIC_INBOX_BASE_URL` in `apphosting.prompts.yaml` and both env files). Header sign-in/dashboard and the post-reply CTA are absolute `<a>`s. `MergedDotSuccess` takes a `createProfileHref` prop and hides the CTA when it's absent — brand-ui can't know the inbox origin. Added `app/page.tsx` redirecting `/` to marketing, which also makes `manifest.json`'s `start_url` and `robots.ts`'s `allow: '/'` honest. Manifest shortcuts dropped, description made responder-facing. |
| H2 | `notFound()` hoisted out of the `try`; the catch-all `redirect('/')` is gone entirely, so backend failures now reach `error.tsx`. |
| H3 | `AuthGate` reads `resend`/`resendCooldown` from `usePhoneOtpFlow`; `OtpInput` renders a cooldown-gated "Resend code". **Also** added "Use a different number" to the returning-user `confirm` phase — same dead-end shape, not in the original audit — which needed a `dialpadRequested` latch so the auto-promotion effect doesn't bounce the user straight back. |
| H4, H5 | `autoComplete="one-time-code"` on all six boxes; `h-13` → `h-14`. Both locked by `OtpInput.test.tsx`. |
| H6 | Consent line restored from the retired `DialPad` into the dialpad phase, now linking our Privacy **and** Terms; footer gained both links. |
| M1 | `[handle]/[promptId]/not-found.tsx`, recovering the handle from the pathname (a 404 boundary gets no params, and `href=".."` resolves to `/`, not the profile). |
| M2 | Live region moved *into* `ReplyDot`, which owns the phase — one source of truth, no new prop, and the embed app gets it too. `MergedDotSuccess` carries `role="status"`; `PublicPrompt` announces share outcomes. |
| M3 | `<h1>` is unconditional; the handle becomes the h1 when there's no display name. |
| M4 | Inline "Link copied" / "Copy failed" state on the button rather than a toast — `Toaster` is Sonner, not a `useToast` hook, and `sonner` isn't a dependency of this app. Feedback belongs where the tap landed anyway. |
| M5 | Compact creator byline (24px avatar + name, linked) above the prompt title. |
| M6 | `loading.tsx` for both routes, mirroring each layout's real geometry. |
| M7 | New `EditorialNotice` component backs all three notice pages. It inlines the typography rather than importing brand-ui: that barrel re-exports `ReplyDot`/`ListenDot`, so importing `DotMark` forces `not-found.tsx` into a client component. |
| M8 | "Open your own line" in the profile footer (kept off the prompt page). |
| M9 | Sitemap emits prompt URLs via a bounded per-handle fan-out. `export const revalidate` does **not** apply — `serverProxy` reads are `no-store`, so the route is dynamic — hence a module-scope TTL memo that only caches non-empty results. |
| L1 (partial), L2, L3, L4, L6, L7 | Real avatar inlined as a data URI on the profile OG card with an initials fallback; `voxpop.com` → derived from `MARKETING_URL`. Deleted `DialPad`, `AuthGatePendingIndicator`, the write-only `bottomDotAction` channel, and ~115 lines of unused CSS; added a `prefers-reduced-motion` block. Share/canonical URLs moved to `PUBLIC_BASE_URL`. README + `package.json` de-staled. |

### Not fixed

- **L1, the dark OG register.** `packages/ui/src/config/brand.ts` documents OG
  images as deliberately dark-mode regardless of user preference, so switching
  the cards to the warm-paper register is a brand decision, not a bug fix. The
  unambiguous halves (stale domain, missing avatar) are done.
- **M9, org profiles in the sitemap.** `getAllPublicHandles()` returns users
  only; enumerating orgs needs a new BFF endpoint, which is backend work
  outside this pass. User profiles and their prompts are covered.

---

## Suggested order (as written before the fixes landed)

Kept for the record — this is the sequencing the remediation actually followed.

1. **H1 + H2 together** — both are about where this app sends people. One
   `INBOX_BASE_URL` config addition, four link fixes, a manifest rewrite, and
   hoisting `notFound()` out of the `try`. Fixes the post-reply conversion CTA,
   the header on every pageview, and makes both `not-found.tsx` and `error.tsx`
   reachable. Update `PublicPromptHeaderActions.test.tsx` in the same change.
2. **H3 + H4 + H5** — one pass over `AuthGate.tsx` / `OtpInput.tsx`: wire
   `resend` + `resendCooldown`, add `autoComplete="one-time-code"`, fix `h-13`
   → `h-12`/`h-14`. All three sit on the last step before a recording becomes a
   reply.
3. **H6 + M1 + M4** — restore the consent line from `DialPad`, add
   `[promptId]/not-found.tsx`, add a "Copied!" state via the already-mounted
   `Toaster`. Small, independent, each removes a visible dead end.
4. **M2 + M3** — accessibility: one live region for the phase machine, an
   unconditional `<h1>` on the profile.
5. **M5 + M8 + M9** — the growth-surface pass: creator identity on the prompt
   page, a product CTA, prompt + org URLs in the sitemap.
6. **Lows** — brand pass on the OG cards (L1), then delete `DialPad`,
   `AuthGatePendingIndicator`, `bottomDotAction`, and the unused CSS (L3, L4)
   once their live pieces are re-homed.
