---
status: active
last_validated: 2026-12-17
---

# Spec: Editorial Register (Public Pages)

<!-- Canonical editorial tokens. Values are HSL triplets consumed via hsl(var(--X))
     in Tailwind. Dark "newsprint on espresso" variants live in packages/design-tokens/src/tokens.css. -->
```yaml
register: editorial
scope: .theme-editorial            # Applied on <body> by apps/public's RootLayout.astro
foundation: packages/design-tokens/src/tokens.css   # imported by apps/public/src/styles/globals.css
colors:
  primary: "12 86% 44%"            # Brand coral #d13610 — unified across both Listen (filled) and Reply (ring) dots
  accentWarm: "20 75% 50%"         # Optional editorial terracotta accent (no longer used on ReplyDot)
  background: "34 36% 97%"         # Warm paper
  foreground: "20 20% 14%"         # Warm ink
  inkStrong: "20 25% 12%"
  inkMuted: "25 14% 32%"
  inkSubtle: "25 14% 42%"         # darkened from 55% for WCAG AA on the 12px meta labels
  surfaceRaised: "0 0% 100%"
  surfaceSunken: "30 25% 94%"
  rule: "28 18% 78%"
typography:
  sans: Rubik                      # --font-rubik, body
  serif: Arvo                      # --font-arvo, all headings/display
radius: 1rem
maxWidth:
  prose: 62ch
  editorial: 72rem
```

The editorial register is the warm-paper visual system that styles the whole `apps/public` app — public creator pages `/@handle` and `/@handle/promptId`. It shares the workspace token foundation defined in `packages/design-tokens/src/tokens.css` (imported by `apps/public/src/styles/globals.css`) but overrides a narrow slice via a `.theme-editorial` class. The dashboard (`apps/web`) never uses this register.

Pair with `specs/design-system.md` — that doc governs the workspace register.

## 1. Register scope

- Applied on `<body>` by the `apps/public` root layout (`apps/public/src/layouts/RootLayout.astro`), and again by the React `PublicShell` wrapper (`apps/public/src/components/layout/PublicShell.tsx`) on the capture surface — the whole public app is editorial.
- Never present in `apps/web` (dashboard, `/login`, `/onboard`, `/settings`, or any authenticated surface).
- Light mode: warm paper (`--background: 34 36% 97%`) + warm ink (`20 20% 14%`).
- Dark mode: "newsprint on espresso" (`--background: 24 14% 9%`) + warm off-white ink.

## 2. Tokens

Defined in `packages/design-tokens/src/tokens.css` under `.theme-editorial` and `.dark .theme-editorial`. Tailwind utilities map them:

| Concept           | CSS var               | Tailwind class                               |
| ----------------- | --------------------- | -------------------------------------------- |
| Paper / bg        | `--background`        | `bg-background`                              |
| Warm ink          | `--foreground`        | `text-foreground`                            |
| Ink ramp          | `--ink-{strong,muted,subtle}` | `text-ink-strong` / `-muted` / `-subtle` |
| Raised surface    | `--surface-raised`    | `bg-surface-raised`                          |
| Sunken surface    | `--surface-sunken`    | `bg-surface-sunken`                          |
| Editorial coral   | `--primary`           | `text-primary` / `bg-primary` / `border-primary` |
| Terracotta accent | `--accent-warm`       | `text-accent-warm` / `bg-accent-warm` / `border-accent-warm` |
| Hairline rule     | `--rule`              | `border-rule` / `bg-rule`                    |
| Editorial shadow  | `--shadow-editorial`  | `shadow-editorial`                           |

Radius is `1rem` on editorial (vs `0.75rem` on workspace). Use standard Tailwind radius utilities (`rounded-xl`, `rounded-2xl`) — they'll pick up the correct value from the register.

## 3. Typography

Two fonts, no custom sizes outside the primitives.

- **Arvo** (`--font-arvo`, `font-heading` / `font-serif`) — all headings, display copy, small-caps meta tags, `PanelHeader` titles on workspace.
- **Rubik** (`--font-rubik`, `font-sans`) — body copy, form UI, navigation labels.

Use the typography primitives in `packages/brand-ui/src/components/typography.tsx` (exported from `@vox-pop/brand-ui`) instead of freestyling:

- `EditorialDisplay` — fluid 32–44px serif hero. Tight `tracking-editorial`. Max `max-w-prose` (62ch).
- `EditorialTitle` — fluid 22–28px serif section title.
- `EditorialLede` — larger body text for descriptions and bios. Muted ink ramp.
- `EditorialMeta` — small-caps Arvo label, `tracking-meta` (0.12em); Courier Prime under `.register-marketing`. Used for "FEATURED", author tags, reply counts, etc.

Width containers: `max-w-prose` (62ch) for text, `max-w-editorial` (72rem) for page-level content rails.

## 4. Dot vocabulary

The two-dots metaphor is the brand core. The dot primitives live in `@vox-pop/brand-ui` (shared with the standalone embed app) and are **register-agnostic** — they read the in-scope `--primary` and shared `:root` surface/shadow tokens, so the same components render editorial coral on public pages and workspace coral in the dashboard. The two _token_ registers stay separate; the dot _components_ are unified (see `design-system.md` § Registers).

### DotMark

The single circular visual primitive (`packages/brand-ui/src/components/DotMark.tsx`).

- `variant`: `filled` (has content), `ring` (awaiting content), `ghost` (merged/quiescent).
- `tone`: `primary` (canonical brand coral — used for both Listen and Reply dots, where `filled` vs `ring` carries the distinction), `accent-warm` (optional editorial terracotta), `muted` (neutral for ghost/merged).
- `size`: explicit pixel size; falls back to `className` sizing.
- `label`: optional Arvo small-caps label rendered inside the circle (auto-hides below 140px).

Every **audio-state indicator** is a `DotMark` — not a bare `<div className="rounded-full">` or a bespoke SVG. The rule is about meaning, not geometry: a circle that says "someone spoke" or "your turn" is a dot, and drawing it any other way is how the two states drift apart. Circles that carry no audio state — the dashboard's unread pip, the decorative pair on `not-found.tsx` — may stay plain elements. The legacy `components/ui/Dot.tsx` has been deleted.

The `ring` variant's stroke is full-strength in every tone (`border-primary`, `border-accent-warm`, and `border-input` for `muted`), never an alpha: a ring means "your turn", so it carries meaning and must clear WCAG 1.4.11's 3:1 on every ground.

### HairlineRipple

The production audio visualizer (`packages/brand-ui/src/components/HairlineRipple.tsx`) — concentric hairline rings spawning at the dot edge on a heartbeat cadence, accelerating/brightening with audio amplitude, honoring `prefers-reduced-motion` (static rings, no RAF). Rendered inside `ListenDot`/`ReplyDot`, and standalone as the dashboard's "now playing" micro-ripple. Replaced `RadialBlob` in PR #563.

### DotPair

Spatial arrangement: vertical column, listen dot on top, reply dot on bottom, optional `between` slot rendered on the connector with hairlines above and below.

Pass `listen`, `reply`, and optional `between` slots. `between` reads as the prompt copy on the editorial prompt page — meta tag, serif title, lede.

An `orbit` variant (asymmetric diagonal arrangement with a curved arc) shipped alongside `stacked` in PR #301 and was removed as dead code in a later cleanup. If a future marketing surface wants an asymmetric, signature composition of the two-dots mark, bring it back at that point with the context to tune it.

## 5. Component inventory

Editorial-only components in `apps/public/src/components/public/`:

- `PublicPrompt.tsx` — editorial prompt page: hero + DotPair + inline share + AuthGateSheet. The in-app `?mode=embed` branch was removed; the chrome-less embed is the standalone `apps/embed` bundle.
- `PublicProfile.tsx` — editorial creator storefront: two-column on md+, identity rail + prompt stream.
- `EditorialPromptCard.tsx` — profile-list card. `featured` (display scale) + `compact` (list tier) variants.
- `EditorialDivider.tsx` — hairline rule with optional centered ornament. Magazine-style section break.
- `AuthGateSheet.tsx` — bottom-sheet wrapper for `AuthGate`, driven by `authGate` from `TwoDotsAuthContext`. `AuthGate` renders its own actions inline; there is no sheet footer CTA.

Shared from `packages/brand-ui/src/components/`:

- `MergedDotSuccess.tsx` — post-submit state. Ghost DotMark + serif confirmation + secondary actions.
- `typography.tsx` — the display/title/lede/meta primitives listed above.

Formerly legacy files, now extracted to `packages/brand-ui/src/components/` (see [`archive/decoupling-migration.md`](archive/decoupling-migration.md) § Phase 4b):

- `ListenDot.tsx`, `ReplyDot.tsx` — back `EmbedPrompt` (the standalone `apps/embed` bundle) and `AudioDot` (the dashboard's reply and prompt panels). Do not delete.
- `PromptCard.tsx` — still exported from `@vox-pop/brand-ui`, but nothing in the tree imports it since the `?mode=card` surface went away.
- When touching them, avoid introducing deep couplings to `apps/web` — no dashboard hooks, no closed-tier state, no `apps/web/src/config/*` references beyond the design tokens. brand-ui is shared with the embed and must stay portable.

## 6. Spacing and rhythm

- Prefer generous vertical rhythm on editorial pages: `space-y-6`, `space-y-8`, `space-y-10` at section level. Avoid `space-y-2` / `space-y-3` from workspace density.
- Max widths: text uses `max-w-prose`; hero images and containers use `max-w-editorial`.
- Horizontal page padding: `px-6` on mobile, `px-10` or more on md+.

## 7. Photography and illustration

None, intentionally. Dots and type carry the editorial mood. No stock photos, no hero illustrations, no decorative icons. Lucide icons appear only in small utility contexts (share button, audio-prompt indicator).

**Amended 2026-08-22, and only for `.register-marketing` (§ 9).** The rule above stays absolute on the capture surface. On the marketing surface, one narrow category is now allowed: **non-representational texture and diagrams that carry an argument**. A perforation field, a hairline coil, a polar plot of reply sources — these are permitted because they are structure, not imagery.

The test is whether the graphic would still be there if it said nothing. A speaker grille that encodes the dot vocabulary earns its place; a photograph of a microphone does not, and the ban on stock photography, hero illustration and decorative icons is unchanged in both registers. If a graphic is carrying data (the polar plot is), it needs a real `aria-label` describing the claim, not the shape.

## 9. Marketing sub-register (`.register-marketing`)

The marketing surface (`/`, `/pricing`, `/help*`, `/privacy`, `/terms`, `/subprocessors`, `/growth`, `/mvno`) runs the editorial palette at a different density. Applied by `MarketingLayout.astro`, which passes `register="marketing"` to `RootLayout`, which puts the class on `<body>` alongside `theme-editorial`. The capture surface does not get it.

**Why it exists.** Both surfaces want one palette — one brand across one origin, which is what the `RootLayout` comment argues for and why the editorial register was extended to the apex in the first place. But they want opposite density. A stranger deciding whether to press record needs a calm, roomy, rounded page. A visitor deciding whether to sign up is reading a directory. Splitting the *palette* would have given the origin two brands; splitting the *layout character* gives it one brand with two voices.

The sub-register therefore overrides **no colour at all**. That is also why it has no twin in `tokens.ts` — `TokenSet` exists for the consumers with no cascade to read (Canvas, OG cards, the mobile theme generator), and none of them render a marketing page.

| Concept | Token | Tailwind | Editorial | Marketing |
| --- | --- | --- | --- | --- |
| Structural surfaces | `--radius-plate` | `rounded-plate` | `1rem` | `0rem` |
| Interactive controls | `--radius` | `rounded-lg` | `1rem` | `1rem` (unchanged) |
| Shared `Button` | — | `rounded-xl` | `0.75rem` | `0.75rem` (unchanged) |

**Right angles on surfaces, radius on controls.** Panels, plates, listing rows and tables square off; buttons and inputs do not. A squared button stops reading as a button, and the whole point of a dense treatment is that the interactive surfaces stay obvious inside it. Reach for `rounded-plate` on structure and leave controls alone — never `rounded-none` on a control to "match".

### Typography — the third face

`font-mono` (Courier Prime, `--font-courier`) joins Arvo and Rubik on this register. Arvo is a slab display face and goes muddy at 11px in caps, so it cannot carry the meta layer these treatments are built on: listing keys, spec rows, rundown columns, timecodes, small-caps labels.

Courier rather than a technical mono because the reference material is printed — directories, run sheets, station logs and set lists are typewriter artefacts. The Tailwind preset names only the role, so swapping the face is one line in `packages/design-tokens/src/fonts.ts` plus each app's loader.

Arvo still owns every heading. Rubik still owns body copy. Mono is the meta layer and nothing else — it is not a body face.

### Allowed treatments

The reference set and the argument for each are in the Dial Tone study. In short: the **Directory** (dense ruled listings, dot leaders, rate tables, thumb index) is the architecture; the **Reply Log** was the apex hero (`ReplyLogHero.astro` — it began as the Rundown and was corrected to a log; the `replyLogHeroes` docblock in `copy/landingCopy.ts` records why) and is no longer rendered by any page since the 2026-10-02 homepage cut; spec plates, station logs, running orders, channel strips and the polar pickup pattern are section-level devices. The **Cord** was tried on `/growth` and `/mvno` and removed — see the dot-vocabulary note below.

The Directory treatment is for **tabular data**: the `/help*` contents listing. `/pricing` lists only the free plan, in one ruled plate. The homepage does not use it: since 2026-10-02 it runs three short beats (the hero with the live widget · how it works · free and questions). Icon-in-a-tinted-square card grids are gone everywhere, per § 7.

### The dot vocabulary on the marketing surface

The two-dot system reaches marketing pages **only as a working control**. The
homepage hero embeds the live widget (`DemoEmbed.astro`), so the dots a
visitor sees are the real recorder and the vocabulary is learned by pressing
it. (Until 2026-10-02 the hero was a player of three placeholder replies,
removed to shorten the page.) There are no
ornamental dots: the static `StringMark`/`CordRule` marks tried on 2026-09-01
were removed the same week because a dot that cannot be pressed reads as
decoration, and did not match the widget's dots anyway.

### Product screenshots

Allowed on the marketing surface as of 2026-09-01, and required on the
homepage's "how it works" beat: today one screenshot, the inbox with a reply
open (`/screens/inbox.png`), swapped below 768px for the same reply on a phone
(`/screens/reply-mobile.png`). Take them at 2x with believable sample replies and
no dev-tool overlays, and caption them as samples. They are neither photography nor illustration (§ 7's ban is
unchanged) — they are the product. Real UI, real-shaped data, `alt` text that
says what the screen shows rather than that it is a screenshot.

## 10. Do / Don't

- **Do** reach for the typography primitives before freestyling an h1.
- **Do** compose `DotMark` + `DotPair` rather than nested `rounded-full` divs.
- **Do** use `border-rule` for editorial dividers (heavier than `border-border`).
- **Don't** hardcode hex colors. There is one coral, `--primary`, defined in `packages/design-tokens/src/tokens.ts`; editorial reads the same value as the workspace. Surfaces with no CSS cascade (OG images, the manifest) take its hex conversions from `BRAND_COLORS` in `packages/ui/src/config/brand.ts`, which `brand.test.ts` checks against the tokens.
- **Don't** mix editorial and workspace in a single page. If a surface is ambiguous (onboarding, growth marketing), decide the register first and commit.
- **Don't** delete `ListenDot` / `ReplyDot` — the standalone embed and the dashboard's `AudioDot` still depend on them.
- **Do** use `rounded-plate` for structural surfaces so they follow the register, rather than hardcoding `rounded-none` or `rounded-2xl`.
- **Don't** square off a control to match a squared plate. Controls keep their radius in every register; that contrast is the point, not an oversight.
- **Don't** reach for `font-mono` as a body face, or on the capture surface. It is the marketing register's meta layer.
