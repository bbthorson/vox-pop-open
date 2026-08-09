---
status: active
last_validated: 2026-07-16
---

# Spec: Editorial Register (Public Pages)

<!-- Canonical editorial tokens. Values are HSL triplets consumed via hsl(var(--X))
     in Tailwind. Dark "newsprint on espresso" variants live in apps/public/src/app/globals.css. -->
```yaml
register: editorial
scope: .theme-editorial            # Applied at apps/public root layout via PublicShell
foundation: apps/public/src/app/globals.css
colors:
  primary: "12 86% 55%"            # Editorial coral (register expression of brand #d13610)
  accentWarm: "20 75% 55%"         # Terracotta — reply dot
  background: "34 36% 97%"         # Warm paper
  foreground: "20 20% 14%"         # Warm ink
  inkStrong: "20 25% 12%"
  inkMuted: "25 14% 32%"
  inkSubtle: "25 14% 55%"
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

The editorial register is the warm-paper visual system that styles the whole `apps/public` app — public creator pages `/@handle` and `/@handle/promptId`. It shares the workspace token foundation defined in `apps/public/src/app/globals.css` but overrides a narrow slice via a `.theme-editorial` class. The dashboard (`apps/web`) never uses this register.

Pair with `specs/design-system.md` — that doc governs the workspace register.

## 1. Register scope

- Applied at the `apps/public` root layout via its dedicated `PublicShell` wrapper (`apps/public/src/components/layout/PublicShell.tsx`) — the whole public app is editorial.
- Never present in `apps/web` (dashboard, `/login`, `/onboard`, `/settings`, or any authenticated surface).
- Light mode: warm paper (`--background: 34 36% 97%`) + warm ink (`20 20% 14%`).
- Dark mode: "newsprint on espresso" (`--background: 24 14% 9%`) + warm off-white ink.

## 2. Tokens

Defined in `apps/public/src/app/globals.css` under `.theme-editorial` and `.dark .theme-editorial`. Tailwind utilities map them:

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

Use the typography primitives in `components/public/typography.tsx` instead of freestyling:

- `EditorialDisplay` — fluid 32–44px serif hero. Tight `tracking-editorial`. Max `max-w-prose` (62ch).
- `EditorialTitle` — fluid 22–28px serif section title.
- `EditorialLede` — larger body text for descriptions and bios. Muted ink ramp.
- `EditorialMeta` — small-caps Arvo label, `tracking-[0.12em]`. Used for "FEATURED", author tags, reply counts, etc.

Width containers: `max-w-prose` (62ch) for text, `max-w-editorial` (72rem) for page-level content rails.

## 4. Dot vocabulary

The two-dots metaphor is the brand core. The dot primitives live in `@vox-pop/embed-ui` (shared with the standalone embed app) and are **register-agnostic** — they read the in-scope `--primary` and shared `:root` surface/shadow tokens, so the same components render editorial coral on public pages and workspace coral in the dashboard. The two _token_ registers stay separate; the dot _components_ are unified (see `design-system.md` § Registers).

### DotMark

The single circular visual primitive (`packages/embed-ui/src/components/DotMark.tsx`).

- `variant`: `filled` (has content), `ring` (awaiting content), `ghost` (merged/quiescent).
- `tone`: `primary` (coral), `accent-warm` (terracotta — reply dot), `muted` (neutral for ghost/merged).
- `size`: explicit pixel size; falls back to `className` sizing.
- `label`: optional Arvo small-caps label rendered inside the circle (auto-hides below 140px).

Every public-page circle should be a `DotMark` — not a bare `<div className="rounded-full">`. The legacy `components/ui/Dot.tsx` has been deleted; all surfaces use `DotMark`.

### HairlineRipple

The production audio visualizer (`packages/embed-ui/src/components/HairlineRipple.tsx`) — concentric hairline rings spawning at the dot edge on a heartbeat cadence, accelerating/brightening with audio amplitude, honoring `prefers-reduced-motion` (static rings, no RAF). Rendered inside `ListenDot`/`ReplyDot`, and standalone as the dashboard's "now playing" micro-ripple. Replaced `RadialBlob` in PR #563.

### DotPair

Spatial arrangement: vertical column, listen dot on top, reply dot on bottom, optional `between` slot rendered on the connector with hairlines above and below.

Pass `listen`, `reply`, and optional `between` slots. `between` reads as the prompt copy on the editorial prompt page — meta tag, serif title, lede.

An `orbit` variant (asymmetric diagonal arrangement with a curved arc) shipped alongside `stacked` in PR #301 and was removed as dead code in a later cleanup. If a future marketing surface wants an asymmetric, signature composition of the two-dots mark, bring it back at that point with the context to tune it.

## 5. Component inventory

Editorial-only components in `apps/public/src/components/public/`:

- `PublicPrompt.tsx` — editorial prompt page: hero + DotPair + inline share + AuthGateSheet. Embed and card modes render optimized responsive layouts built on these same modular primitives.
- `PublicProfile.tsx` — editorial creator storefront: two-column on md+, identity rail + prompt stream.
- `EditorialPromptCard.tsx` — profile-list card. `featured` (display scale) + `compact` (list tier) variants.
- `EditorialDivider.tsx` — hairline rule with optional centered ornament. Magazine-style section break.
- `AuthGateSheet.tsx` — bottom-sheet wrapper for `AuthGate`. Reads `bottomDotAction` from `TwoDotsAuthContext` and surfaces dialpad submit as the sheet's primary CTA.
- `MergedDotSuccess.tsx` — post-submit state. Ghost DotMark + serif confirmation + secondary actions.
- `typography.tsx` — the display/title/lede/meta primitives listed above.

Legacy files kept for `?mode=embed` and `?mode=card`:

- `ListenDot.tsx`, `ReplyDot.tsx`, `PromptCard.tsx` — still used by embed and card-mode surfaces. Do not delete.
- **These files are the seed of `packages/embed-ui/`** (see [`archive/decoupling-migration.md`](archive/decoupling-migration.md) § Phase 4b). When touching them, avoid introducing deep couplings to `apps/web` — no dashboard hooks, no closed-tier state, no `apps/web/src/config/*` references beyond the design tokens. They'll be extracted as an open-source package during Phase 4b; keeping them portable in-place makes the move mechanical.

## 6. Spacing and rhythm

- Prefer generous vertical rhythm on editorial pages: `space-y-6`, `space-y-8`, `space-y-10` at section level. Avoid `space-y-2` / `space-y-3` from workspace density.
- Max widths: text uses `max-w-prose`; hero images and containers use `max-w-editorial`.
- Horizontal page padding: `px-6` on mobile, `px-10` or more on md+.

## 7. Photography and illustration

None, intentionally. Dots and type carry the editorial mood. No stock photos, no hero illustrations, no decorative icons. Lucide icons appear only in small utility contexts (share button, audio-prompt indicator).

## 8. Do / Don't

- **Do** reach for the typography primitives before freestyling an h1.
- **Do** compose `DotMark` + `DotPair` rather than nested `rounded-full` divs.
- **Do** use `border-rule` for editorial dividers (heavier than `border-border`).
- **Don't** hardcode hex colors. Editorial coral (`hsl 12 86% 55%`) is not a second brand — it's the register's expression of the canonical `#F65831`, annotated in `@vox-pop/ui`'s `config/brand.ts` (`packages/ui/src/config/brand.ts`).
- **Don't** mix editorial and workspace in a single page. If a surface is ambiguous (onboarding, growth marketing), decide the register first and commit.
- **Don't** delete legacy `ListenDot` / `ReplyDot` / `PromptCard` yet — embed and card modes still depend on them.
