---
status: active
last_validated: 2026-12-04
---

# Spec: Design System & UI Patterns

<!-- Canonical workspace tokens. Values are HSL triplets consumed via hsl(var(--X))
     in Tailwind. Light and dark variants both live in packages/design-tokens;
     apps/web/src/app/globals.css only @imports them. -->
```yaml
register: workspace
foundation: packages/design-tokens/src/tokens.css
colors:
  primary: "12 86% 44%"         # Warm coral (dark: 14 88% 62%)
  accent: "32 70% 62%"          # Warm gold
  background: "36 30% 99%"
  foreground: "20 20% 14%"
  destructive: "0 72% 42%"       # dark: 0 85% 68%, dark ink on the fill
  success: "174 80% 24%"        # teal, not green (dark: 170 55% 52%)
  warning: "32 95% 31%"         # dark: 38 92% 56%
  info: "205 85% 36%"           # dark: 199 89% 56%
typography:
  sans: Rubik                   # --font-rubik, body + UI
  heading: Arvo                 # --font-arvo, headings + PanelHeader title
radius: 0.75rem
panelHeader:
  height: 3rem                  # h-12
zIndex:
  panel: 10
  sideOverlay: 20
  stickyHeader: 30
  sidebar: 40
  modal: 50
```

## Registers

Vox Pop runs two coexisting visual registers:

| Register      | Applies to                                              | Feel                                                      |
| ------------- | ------------------------------------------------------- | --------------------------------------------------------- |
| **Workspace** | the dashboard, onboarding, settings, login/focus        | Dense-pro, Linear/Vercel-inspired, utilitarian            |
| **Editorial** | Creator public pages (`/@handle`, `/@handle/promptId`)  | Warm paper, serif display, generous whitespace, magazine  |

Both registers share one token foundation (`:root` CSS variables in `packages/design-tokens`). The Editorial register is a scoped overlay applied via a `.theme-editorial` class: apps/public sets it on `<body>` in `RootLayout.astro` (the whole public web is editorial) and again on `PublicShell`'s root, and apps/embed sets it on its own root. apps/web never adopts it, except to render the editorial profile card preview (`ProfilePreview`). It overrides a narrow slice of tokens (`--background`, `--primary`, `--radius`, etc.) and adds its own ink/surface/rule ramp. Dashboard pages never receive this class.

- **This doc** covers the Workspace register.
- **Editorial register**: see `specs/design-system-public.md` for tokens, typography, dot vocabulary, and component inventory.

Never apply editorial tokens inside dashboard routes (the `(dashboard)` route group, served at the app root; legacy `/dashboard` paths redirect there). Never apply workspace tokens to creator public pages. The `PanelHeader` title switched to Arvo is the only sanctioned _token_ crossover — a subtle editorial nod within workspace density.

> **Package rename, 2026-08-22.** The component layer described below lives in
> `@vox-pop/brand-ui`, which until this date was `@vox-pop/embed-ui`. Nothing about the
> components changed — the old name was after apps/embed, which takes exactly one export
> (`EmbedPrompt`) of the ~30 here, while apps/web and apps/public take the rest. Its own
> barrel doc still described it as serving "apps/web's public pages", a surface that moved
> to apps/public in the capture split. Older references in `specs/archive/` and
> `docs/archive/` keep the previous name deliberately, as historical record.

**Shared dot components are not a token crossover.** `DotMark`, `ListenDot`, and `HairlineRipple` (all in `@vox-pop/brand-ui`) are register-agnostic: they read whatever `--primary` / `--surface-raised` / shadow tokens are in scope (the `:root` "Cross-register semantic tokens" shared by both registers), and never pull in the `.theme-editorial` overlay. So the dashboard reuses the same dot primitive + hairline visualizer as the public pages — it simply resolves the workspace coral. The two _token_ registers stay separate; only the _component_ layer is unified.

## Goal
Establish a professional, high-density "Dashboard" architecture inspired by modern dev tools (Linear, Vercel, Jules).

## Visual Principles
* **Density:** Use full screen width. No constrained "phone frames."
* **Navigation:** Sidebar for dashboard, clean header for public pages.
* **Materials:** Flat warm surfaces and subtle borders (`border-border/50`). No heavy shadows and no frosted glass (`backdrop-blur` over a translucent card).
* **Data-First:** Tables and grids over "cards" and animations.

## 1. Color tokens — one source, three consumers

**Source of truth:** `packages/design-tokens/src/tokens.ts` and its CSS twin
`packages/design-tokens/src/tokens.css`. No other palette value is hand-picked.

- **Light mode:** warm near-white paper (`36 30% 99%`) over a warm ink ramp.
- **Dark mode:** warm espresso (`24 14% 7%`) — not navy, not pure black.
- **Primary:** warm coral `12 86% 44%` (dark `14 88% 62%`) — *not* blue. 44% is
  the lightest coral that clears AA as a fill under white text and as link text
  on both registers' grounds; `tokens.ts` records the measurements. Accent is
  warm gold `32 70% 62%`.
- **Status colors** (`destructive`, `success`, `warning`, `info`) were retuned
  on 2026-11-06 by the same method as primary: one value per register that
  clears AA as text on every ground (page, card, muted, sunken, its own 5%/10%
  tint) *and* as a fill under its `-foreground`. In the light registers that
  means dark fills under white; in the dark registers, light fills under dark
  ink. `tokens.ts` records the measurements.
- **Status never rides on colour alone.** Text-safe on near-white means dark,
  so in the light registers `success` and `destructive` sit within ~1.2:1 of
  each other in lightness. `success` is teal (hue 174) rather than green so a
  red-green colour-blind reader still separates the two, but the rule is the
  real fix: every status carries a word or an icon (`StatusBadge`'s label, the
  sentiment legend's Smile/Meh/Frown, the admin health check's
  CheckCircle/XCircle).

**The two registers share a palette family.** As of the workspace recolor, the
workspace register uses editorial's hue family (warm, hue 20–36), its ink ramp,
and its primary/accent values. What still separates them is *density character*,
not color: a brighter working surface in light (99% vs editorial's 97% paper), a
deeper ground in dark (7% vs 9%), a lighter `muted`, and the tighter `0.75rem`
radius against editorial's `1rem`. The registers remain separate scopes — the
rule about never applying `.theme-editorial` inside dashboard routes still
holds — they simply no longer disagree about what color things are.

Values are stored as bare HSL fragments (`12 86% 44%`) so they can be consumed
as `hsl(var(--primary))`. Each consumer reads that one source differently:

| Consumer | How it reads the tokens |
| --- | --- |
| `apps/web`, `apps/public`, `apps/embed` | `globals.css` (apps/embed: `src/embed.css`) does `@import "@vox-pop/design-tokens/tokens.css"` (plus `motion.css`); Tailwind v3 resolves `bg-primary` etc. through the shared preset. |
| Canvas / JS at runtime | `tokens.ts` (`lightTokens`/`darkTokens`), or `getComputedStyle` — see "Canvas and CSS Variables" below. |
| `apps/mobile` | **Generated.** `apps/mobile/scripts/generate-theme.mjs` reads `tokens.ts` (via the built `dist/tokens.js`) and emits `src/styles/tokens.css` (a Tailwind v4 `@theme` block) plus `src/theme.generated.ts` (hex, for props that take a JS color). |
| OG images / manifest / `theme-color` | `BRAND_COLORS` in `@vox-pop/ui/config/brand`: hex conversions asserted against `tokens.ts` by `brand.test.ts`. OG cards are drawn in the editorial register (`bgPaper`, `ink`, `inkMuted`, `rule`). |

**Mobile is generated, never hand-copied.** `apps/mobile` previously kept a
hand-maintained `src/theme.ts` of hex constants with a comment asking the next
person to keep it in sync with the web palette. It drifted — its `foreground`
was `#0F172A` (Tailwind's slate-900) where the actual token `222 47% 11%`
converts to `#0f1729`. That file is gone. Regenerate with:

```bash
npm run theme -w @vox-pop/mobile        # rewrite the two generated files
npm run theme:check -w @vox-pop/mobile  # CI: fails if they are stale
```

Both generated files are committed so a fresh clone builds without running the
generator, and CI re-runs it and diffs — the same idiom as `openapi:check`.
Changing a color therefore means editing `tokens.ts`/`tokens.css` and
re-running the generator; it is never correct to edit
`apps/mobile/src/styles/tokens.css` or `src/theme.generated.ts` directly.

Mobile deliberately does **not** consume `@vox-pop/design-tokens/tailwind-preset`:
that export is a Tailwind v3 config object, and mobile is on Tailwind v4, which
is CSS-first.

## 2. Mobile Interaction Pattern: Stacked Views

On mobile screens (`< md`), clicking a list item (e.g., a Prompt) should NOT trigger a full page navigation.

Instead, it should open a `Sheet` (Slide-over) or a sliding pane containing the detail view.

**Behavior:**
- **Prompts List:** The root view.
- **Replies List:** Slides in over the prompts list.
- **Reply Detail:** Slides in over the replies list.

**Rationale:** For an audio-heavy app, this is crucial. If a user is listening to a queue of replies on the main list, navigating away to see details would stop the audio. By using a slide-over pane, you can keep the audio player (which could live in the global layout) persistent and uninterrupted while they drill into details.

## 3. Animations

The application uses specific animations to enhance user feedback without being distracting.

### Mobile Dashboard Navigation (Workspace register)

Workspace-register only — the dashboard on mobile (`< md`). Built on framer-motion (already a dependency); see `specs/frontend-patterns.md` § Mobile List ↔ Detail Layout for the mechanics.

- **List ↔ detail panes** (`WorkspaceLayout`): the detail pane slides in over a still-mounted list via `AnimatePresence` (paired enter/exit), and can be **swiped right to dismiss** (drag follows the finger; commits past the distance/velocity thresholds in `config/timing.ts` `GESTURE`). Slide duration is `ANIMATION.PANE_SLIDE_MS`, easing `cubic-bezier(0.4,0,0.2,1)`.
- **Bottom nav** (`MobileBottomNav`): an animated active indicator slides between tabs via a shared `layoutId` (spring); icons give `whileTap` scale feedback; tapping fires a short `navigator.vibrate(8)` haptic (guarded — no-op where unsupported).
- **Reduced motion:** honored per-component via framer-motion `useReducedMotion()` — drag disabled, slides become opacity crossfades, the nav indicator moves instantly. There is no global `prefers-reduced-motion` CSS guard; do not rely on one.

## 4. Dashboard Controls

To maintain a consistent and high-density view across both mobile and desktop environments, dashboard controls should follow this pattern:

*   **No controls row.** Search and filter/sort live inside `PanelHeader` (§7), so every list panel is one bar of chrome over its rows on mobile and desktop alike. `ListControls` / `PanelControls`, which drew a second bar under the header, are gone.
*   **Filtering:** Use `PanelFilter` (`apps/web/src/components/layout/PanelFilter.tsx`), a borderless `Select`, rather than rows of buttons. Its label is the trigger's accessible name, not visible text.
*   **Search:** Use `PanelSearch` (`apps/web/src/components/layout/PanelSearch.tsx`) in the header's leading slot: a magnifier that expands into a field and hides the title and filter while open.

## 5. Branding: Two Dots

The Vox Pop brand identity is built around **two dots** — representing two people in async conversation. The dots are disconnected (async, not real-time) but paired, like the circles of a phone handset or tin cans on a string.

**A third reading, and a useful one:** stacked vertically at the sizes the app
icon and `DotPair` actually use, the two dots also read as a **classic speaker
cabinet** — woofer and tweeter. That reading is a feature, not a coincidence to
design away. All three metaphors (handset, tin cans, speaker) say *audio between
two people*, and the asymmetric `filled`/`ring` pairing survives each of them.
Keep it in mind when tuning dot sizes and the gap: making the two dots equal in
size, or closing the gap, collapses the speaker reading and the handset reading
at once.

### The mark

The app icon **is** the two dots, using `DotMark`'s own vocabulary so the logo
and the product speak one language:

| position | variant | meaning |
|---|---|---|
| top | `filled` | "content lives here" — the prompt, already recorded |
| bottom | `ring` | "awaiting content" — your reply, not yet given |

That asymmetry states the whole product in one glyph: someone spoke, your turn.
The dots do not touch and there is no connector — they are "disconnected but
paired", so the gap is generous on purpose. At small sizes the silhouette
resolves to a colon, the delimiter this section already calls brandable.

It replaced a generic audio waveform, which said nothing about the product —
every podcast app has a waveform and none of them mean async conversation by it.

**Generated, never hand-drawn:** `scripts/generate-icons.mjs` emits the SVG from
`BRAND_COLORS.primary` and renders every PNG/ICO from it, through
`@resvg/resvg-wasm` so the output is identical on every platform.

```bash
npm run icons          # rewrite the SVG + PNG + ICO set, web, public and mobile
npm run icons:check    # CI: fails if the committed set is stale
```

CI runs `icons:check` beside `theme:check`. The script was committed on
2026-11-06; before that `.gitignore`'s `/scripts/*` had silently kept it out of
the repo, and the committed set was frozen.

Hand-editing `favicon.svg` or the `icons/` PNGs is how the old mark ended up
carrying `#F65831` two token changes after that value stopped existing. The one
sanctioned divergence is the 16px ICO entry, which uses a solid reply dot: at
that size the ring's counter falls under a device pixel and fills in, so the
mark reads as a smudge. Optical correction, documented in the generator.

`apps/mobile/assets/*` is covered too: `icon.png` is the full-bleed square
tile (the stores apply their own mask), `adaptive-icon.png` is the dots alone on
a transparent ground inside Android's 66% safe zone (`app.json` supplies the
coral as `adaptiveIcon.backgroundColor`), `splash-icon.png` is the rounded tile
at 40% of the canvas, and `favicon.png` is the 48px tile. Until 2026-11-06 this
was different artwork, the retired waveform in the pre-recolor orange.

### Visual Metaphor

The two dots are the UI. On the public prompt page (`/@handle/promptId`), the page **is** the brand:
- **Top dot**: Listen to the prompt (audio playback with progress ring)
- **Bottom dot**: Record your reply (mic → recording → send)
- **Connection line**: Prompt title and author between the dots

### Animation Sequence

1. **Entry**: none on first paint (`initial={false}`, so the server-rendered hero is visible before hydration); later idle ↔ merged swaps cross-fade
2. **Auth mode**: `AuthGateSheet` slides up as a bottom sheet over the page (phone dial pad → OTP, or an AT Protocol handle); the dots and prompt hero stay visible behind it
3. **Success — Dots Merge**: After a successful reply, both dots fade out and a single merged dot with a checkmark springs in at center. This represents the prompter and replier being aligned/connected. Around it:
   - The line "Thanks — we got it." / "{creator} will hear it next."
   - CTA: "Create your profile", for new users only
   - "Send another reply" (resets to the two-dot state) · "See more from {creator}"

### URL Scheme

- `/@brad` — Public profile (user's prompts)
- `/@brad/promptId` — Public prompt page (two-dots layout)
- `/@brad:@sara` — **proposed, not built**: private DM thread (authenticated, never shared publicly)

The **colon** (`:`) is a brandable URL delimiter unique to Vox Pop — two dots, two people, async connection. Future work: explore using symbols in URLs to distinguish public posts/replies vs DMs.

### Components

- `DotMark` (`packages/brand-ui/src/components/DotMark.tsx`) — The **single, register-agnostic** circle primitive. `variant` × `tone` API. Used across public pages, embed, the new-prompt page, and the dashboard reply detail. Replaced the legacy `components/ui/Dot.tsx` everywhere (that file is now deleted).
- `DotPair` (`packages/brand-ui/src/components/DotPair.tsx`) — Spatial arrangement primitive. Vertical column (listen · between · reply) by default; `orientation="responsive"` goes side-by-side at wider breakpoints. An `orbit` variant shipped in PR #301 and was removed as dead code.
- `TwoDotsAuthContext` — Shared state bus: auth gate (request/dismiss, the pending recording), merge state, `isNewUser`.
- `ListenDot` — Audio playback UI (progress ring, play/pause, `HairlineRipple`). Register-agnostic; the dashboard reply detail reuses it via `AudioDot`, passing optional `mediaSession` for lockscreen controls.
- `AudioDot` (`packages/brand-ui/src/components/AudioDot.tsx`) — `DotMark` + `ListenDot` composite (player or `fallback`, one circle). Every listen-dot call site uses it; `ReplyDot` and `RecordingContent` deliberately own their own `DotMark`.
- `HairlineRipple` (`packages/brand-ui/src/components/HairlineRipple.tsx`) — The production audio visualizer: concentric hairline rings on a heartbeat cadence, accelerating with amplitude. Honors `prefers-reduced-motion`. Replaced `RadialBlob` (PR #563). Also used standalone as the "now playing" micro-ripple on dashboard reply rows.
- `ReplyDot` — Recording state machine (idle → recording → review → (authenticating) → sending → success).
- `MergedDotSuccess` — Editorial success layout (merged DotMark + serif line + secondary actions).
- `AuthGate` — Phone OTP flow (dial pad → OTP), with an AT Protocol handle sign-in alternative.
- `AuthGateSheet` — Bottom-sheet wrapper around `AuthGate` used on the editorial prompt page.
- `TwoDotsLayout` — Legacy vertical composition. **Retired and deleted**. Embed and card viewports have been fully migrated to use the modular `PublicPrompt.tsx` responsive layouts.

### Canvas and CSS Variables

The Canvas API cannot resolve CSS variable references like `hsl(var(--primary))`. When using Canvas (e.g., `HairlineRipple`), resolve CSS variables at runtime:

```typescript
const raw = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
const color = `hsl(${raw})`; // "12 86% 44%" → "hsl(12 86% 44%)"
```

Alternatively import `lightTokens`/`darkTokens` from `@vox-pop/design-tokens/tokens`,
which holds the same fragments without needing a layout pass. On React Native
there is no `getComputedStyle`: use `themeFor()` from
`apps/mobile/src/theme.generated.ts`, or `useCSSVariable` from `@/tw` to read a
variable out of the react-native-css store.

## 6. General Styling Rules

- **Text sizes**: Use standard Tailwind only (`text-xs`, `text-sm`, `text-base`, `text-lg`). Never use `text-[Npx]`, and never a fluid `text-[clamp(…)]` either; `text-2xs` is the token for fine print. Fluid serif headings have named sizes in the preset: `text-display` (32–44px, page and profile headings), `text-display-hero` (24–44px, the public prompt hero), `text-display-hero-long` (20–36px, the same hero for a title over 40 characters — pick it with `heroSizeFor()`), `text-display-compact` (16–24px, the embed) and `text-title` (22–28px, section titles). Reach them through `EditorialDisplay`'s `size` prop and `EditorialTitle` rather than the class. A new size goes in the preset and in `packages/design-tokens/src/font-sizes.mjs`, which teaches the `cn` helpers the name (without it `tailwind-merge` reads `text-display` as a colour and drops one of the two). Both this and the color rule below are lint errors (`vox-pop/no-arbitrary-font-size`, `vox-pop/no-hardcoded-colors`) in apps/web, apps/public, packages/ui and packages/brand-ui; apps/mobile enforces the color rule.
- **Colors**: Use CSS variables via Tailwind (`text-primary`, `bg-success`, `text-destructive`, `bg-warning`). Never hardcode colors like `text-green-600` or `bg-red-500`, and never write a raw hex literal in a component.
  - **On mobile** the same class names work — that is the point of the generated `@theme` block, so a class lifted from `apps/web` resolves unchanged. Import the wrapped primitives from `@/tw` (plain `react-native` exports ignore `className`). When an API demands a JS color string rather than a class — `tabBarActiveTintColor`, a lucide icon `color` — use `themeFor(useColorScheme())` from `@/theme.generated`, not a literal.
- **`--border` vs `--input`**: these are two different jobs and hold two
  different values. Do not use one for the other.
  - `border-border` — **decoration**: card edges, panel chrome, the
    `border-b border-border/50` hairlines the dense lists are built on. Quiet
    on purpose (1.28 against the page); it is separating regions, not
    identifying anything.
  - `border-input` — **control boundaries**: inputs, textareas, selects,
    outline buttons, OTP cells, segmented controls. WCAG 1.4.11 asks 3:1 of the
    visual information that identifies a UI component, and our controls use
    `bg-background` — the same fill as the page behind them — so the border is
    the *only* thing saying "this is a field". Values are chosen as the lightest
    that clear 3:1 on every ground a control can sit on, the tightest being
    editorial's sunken surface at 3.12 (light) and its raised surface at 3.17
    (dark).

  They were the same value until the split, which is exactly why call sites
  drifted across the line invisibly — `input.tsx` was on `border-border` while
  `select.tsx` was on `border-input`, and nothing looked wrong because the two
  resolved identically. If you add a control, use `border-input`; if you find
  yourself softening a control's edge or focus ring with an alpha modifier,
  that's the same bug in a new place.
- **Z-index layers**: 10 (panels), 20 (side overlays), 30 (sticky headers, mobile panes), 40 (sidebars), 50 (modals/dialogs/dropdowns).
- **Panel headers**: Always `h-12` with `PanelHeader` component.
- **App header (the top bar)**: geometry comes from
  `@vox-pop/ui/config/app-header`, never from inline classes. The product ships
  the bar from two components that cannot import each other — apps/web's
  `AppHeader` (Next client component) and apps/public's `SiteHeader` (rendered
  under Astro) — so the shared thing is the class contract: `APP_HEADER_BAR`
  (`border-border/50`, `shrink-0`) plus `APP_HEADER_HEIGHT` (`h-14 md:h-16`;
  the capture surface uses the sanctioned `APP_HEADER_HEIGHT_COMPACT`, fixed
  `h-14`), one `APP_HEADER_ROW` capped
  by an `APP_HEADER_MEASURE` (`full` on the dashboard, `wide`/80rem on
  focus + marketing, `editorial`/72rem on the capture surface), and two clusters
  inside it (`APP_HEADER_LEFT`, `APP_HEADER_RIGHT`), plus apps/web's optional
  centered slot on non-dashboard pages. The brand lockup
  is mark + Arvo wordmark on every surface. Both apps have a test asserting
  they render these; add a named token to the module rather than a one-off
  class if a surface genuinely needs to differ.

## 7. Dashboard Panel Composition

The two-pane dashboard layout (Prompts / Inbox / Relationships tabs) gives every list panel the same two-tier composition: one header bar, then rows. The primitives live in `apps/web/src/components/layout/`.

```
┌──────────────────────────────────────────┐
│ [🔍]  TITLE (Arvo small-caps)  [filter ▾]│  ← PanelHeader  (h-12 sticky)
│       PanelSearch        PanelFilter     │     left · title · right
├──────────────────────────────────────────┤
│ panel-specific extras (count / chips)    │  ← optional sibling rows
├──────────────────────────────────────────┤
│ DashboardListRow                         │  ← scrollable content
│ DashboardListRow                         │
└──────────────────────────────────────────┘
```

### PanelHeader

- Fixed `h-12`, sticky, Arvo small-caps title (`font-heading font-bold uppercase tracking-[0.08em] text-[0.8125rem]`). The custom `text-[0.8125rem]` and `tracking-[0.08em]` here are the one sanctioned exception to the "no arbitrary text sizes" rule in §6 — they're tokenized in the component, not duplicated by callers.
- List panels are titled with the tab noun: `"Prompts"`, `"Inbox"`, `"Relationships"` (`RELATIONSHIPS_TAB_LABEL` in `packages/shared/types/people.ts`; one row there is a "contact"). Detail panels are titled with the instance (the handle or prompt title) via `titleAs="instance"`, not a type noun like "Reply Detail".
- `PanelHeader` is a pure `left | title | right` layout. List panels put `PanelSearch` in `left` and their `PanelFilter`(s) in `right` (status before sort); detail panels put a mobile-only back `IconButton` in `left` and the pane's icon actions in `right`.
- The filter per panel:
  - **Inbox:** "View" — composes (status × readStatus) into Unread / Live / Archived / All; search is server-side.
  - **Prompts:** "View" (Live / Archived / All), then "Sort"; search is client-side over the loaded list.
  - **Relationships:** "Sort"; search is client-side over the loaded list.
- Opening search hides the title and the filter (they are not rendered, so they leave the tab order too). See the docblocks in `PanelSearch.tsx` and `PanelFilter.tsx` for why.

### DashboardListRow

Canonical list-row primitive. Slot composition so panel-specific content (avatars, action menus, sentiment bars, etc.) drops into well-defined positions without each panel reinventing the wheel.

```ts
interface DashboardListRowProps {
  isSelected?: boolean;
  onSelect?: () => void;
  leftSlot?: React.ReactNode;      // avatar / icon / checkbox
  title?: React.ReactNode;
  titleBadges?: React.ReactNode;   // inline pills next to title (unread dot, status)
  metaLine?: React.ReactNode;      // secondary line under title
  extraRow?: React.ReactNode;      // optional third row (transcription, sentiment bar)
  rightSlot?: React.ReactNode;     // chevron / menu / action buttons
  emphasis?: 'default' | 'subtle' | 'unread';
  testId?: string;
  className?: string;
  children?: React.ReactNode;      // escape hatch for special compositions
}
```

- Renders as `<div role="button" tabIndex={0}>` when `onSelect` is given (a plain `div` otherwise), so internal interactive elements (Links, action menus, play buttons) nest cleanly. Keyboard activation via Enter/Space; ArrowUp/ArrowDown move focus between rows.
- Padding `px-4 py-3`, border `border-b border-border/50`, slot gap `gap-3`.
- Selection treatment: `bg-accent/15` + `border-l-primary` on a 2px left rail. A `border-l-2 border-l-transparent` baseline always reserves the 2px so layout doesn't shift when state flips.
- Hover (interactive rows only): `bg-accent/10` — deliberately lighter than the selected tint, so a hovered row never outweighs the selected one.

> **Tints, never the raw `--accent`.** In this system `--accent` is a brand
> warm gold, not the muted highlight shadcn's `bg-accent` normally denotes.
> Filling a row with it puts `text-muted-foreground` metadata far below AA —
> selecting a row made it *less* legible than leaving it alone (audit finding
> **D7**). Measured against `--surface-raised` (the list-pane background),
> `muted-foreground` contrast, before and after the workspace recolor:
>
> | background | light (was → now) | dark (was → now) |
> |---|---|---|
> | unselected baseline | 4.75 → **6.16** | 6.98 → **6.98** |
> | `bg-accent/10` (hover) | 4.38 → **5.73** | 5.85 → **6.10** |
> | `bg-accent/15` (selected) | 4.21 → **5.52** | 5.24 → **5.66** |
> | `bg-accent` (solid fill) | 2.16 → 2.81 | 1.35 → 1.40 |
>
> Two things changed. `--muted-foreground` moved from a cool `215 16% 47%` to a
> warm `25 12% 38%`, which is the app-wide token darkening this note used to
> defer; and `--accent` dropped from a saturated `35 100% 50%` to `32 70% 62%`.
> Together those put both tints comfortably over AA in both schemes — the hover
> and selected states are no longer a contrast compromise.
>
> **A solid `bg-accent` fill is still not for metadata** (2.81 / 1.40). What
> changed is that it now has a safe pairing: `--accent-foreground` is warm
> near-black rather than white, measuring **7.60** light and **5.00** dark
> against the accent. So a filled accent surface is legible if — and only if —
> its text uses `text-accent-foreground`. Rows use tints regardless.
>
> The 2px `border-l-primary` rail — not the fill — is what actually signals
> selection, which is why a light tint is sufficient.
>
> **Menus and selects use the same rail.** `DropdownMenu` and `Select` items
> reserve a transparent 2px left rail and turn it `primary` on the highlighted
> item, with the `accent/15` tint as the second cue (`ITEM_HIGHLIGHT` in
> `packages/ui/src/components/ui/dropdown-menu.tsx`). The tint alone is ~1.1:1
> against the menu surface; the rail clears 4.9:1. It is the one indicator for
> pointer and keyboard alike, so those items switch off the global
> `*:focus-visible` ring, which spilled over neighbouring items.
- Emphasis variants:
  - `default` — normal row
  - `subtle` — `opacity-60` for archived/inactive
  - `unread` — `bg-muted/50` background; selection still wins over unread

### Filter chips

Active-filter chips under the header use `Chip variant="removable"` (`packages/ui/src/components/ui/chip.tsx`): the whole chip is the clear control, with a trailing `X`. Same height and type scale as `Badge` — no custom chip styling per panel. `Chip` also covers static pills (`variant="static"`) and on/off filters (`variant="toggle"`, `aria-pressed`).

### What NOT to do

- Don't add a second bar of chrome under `PanelHeader`. Filters and search belong in its slots; a row of controls beneath it costs a reply and a half of list on a phone.
- Don't bake panel-specific styling into `DashboardListRow`. Pass it via `className` or, if it's a reusable state, lift it into a new `emphasis` variant (as we did for `unread`).
- Don't override the primitive's text scale inside `metaLine`. The wrapper provides `text-xs text-muted-foreground`; if a row needs a bigger font there, the design needs rethinking, not a `text-sm` override.

## 8. Dashboard Information Density
- **Lists and Rows**: Standardize information density across all lists using `DashboardListRow` to ensure equal visual weight, hover interactions, and uniform borders.
- **metaLine**: Always standardize secondary text formats within `metaLine`. Use `·` (middle dot, wrapped in `<span aria-hidden="true">·</span>`) for separation.
- **Status Badges**: Use the shared `StatusBadge` primitive (`packages/ui/src/components/ui/StatusBadge.tsx`) for `active` / `archived` indicators on prompt rows. It wraps shadcn `Badge variant="secondary"` with the `MetaLabel` treatment (`text-2xs`, uppercase, `tracking-label`), so panels never reach for the raw class strings. Reach for `Badge` directly only when introducing a genuinely new status that doesn't fit the pattern — and lift the new variant into `StatusBadge` the second time it's used.
- **Separators**: Divide with a border on the content itself (`border-t border-border` on the section that follows, or `divide-y divide-border` on a list container), never a standalone `<div className="h-px bg-border" />`. The shadcn `Separator` this used to prescribe was never imported by any app and was removed from `@vox-pop/ui` on 2026-11-06.
