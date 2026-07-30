---
status: active
last_validated: 2026-07-16
---

# Spec: Design System & UI Patterns

<!-- Canonical workspace tokens. Values are HSL triplets consumed via hsl(var(--X))
     in Tailwind. Light and dark variants both live in packages/design-tokens;
     apps/web/src/app/globals.css only @imports them. -->
```yaml
register: workspace
foundation: packages/design-tokens/src/tokens.css
colors:
  primary: "12 92% 58%"         # Warm coral
  accent: "35 100% 50%"         # Golden orange
  background: "0 0% 100%"
  foreground: "222 47% 11%"
  destructive: "0 84.2% 60.2%"
  success: "158 64% 42%"
  warning: "38 92% 50%"
  info: "199 89% 48%"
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
| **Workspace** | `/dashboard`, onboarding, settings, login/focus         | Dense-pro, Linear/Vercel-inspired, utilitarian            |
| **Editorial** | Creator public pages (`/@handle`, `/@handle/promptId`)  | Warm paper, serif display, generous whitespace, magazine  |

Both registers share one token foundation (`:root` CSS variables in `packages/design-tokens`). The Editorial register is a scoped overlay applied via a `.theme-editorial` class on `Shell`, toggled by `AppLayout` when `publicHandle` is truthy. It overrides a narrow slice of tokens (`--background`, `--primary`, `--radius`, etc.) and adds its own ink/surface/rule ramp. Dashboard pages never receive this class.

- **This doc** covers the Workspace register.
- **Editorial register**: see `specs/design-system-public.md` for tokens, typography, dot vocabulary, and component inventory.

Never apply editorial tokens inside `/dashboard` routes. Never apply workspace tokens to creator public pages. The `PanelHeader` title switched to Arvo is the only sanctioned _token_ crossover — a subtle editorial nod within workspace density.

**Shared dot components are not a token crossover.** `DotMark`, `ListenDot`, and `HairlineRipple` (all in `@vox-pop/embed-ui`) are register-agnostic: they read whatever `--primary` / `--surface-raised` / shadow tokens are in scope (the `:root` "Cross-register semantic tokens" shared by both registers), and never pull in the `.theme-editorial` overlay. So the dashboard reuses the same dot primitive + hairline visualizer as the public pages — it simply resolves the workspace coral. The two _token_ registers stay separate; only the _component_ layer is unified.

## Goal
Establish a professional, high-density "Dashboard" architecture inspired by modern dev tools (Linear, Vercel, Jules).

## Visual Principles
* **Density:** Use full screen width. No constrained "phone frames."
* **Navigation:** Sidebar for dashboard, clean header for public pages.
* **Materials:** Use `backdrop-blur`, subtle borders (`border-border/50`), and deep navy/zinc backgrounds instead of heavy shadows.
* **Data-First:** Tables and grids over "cards" and animations.

## 1. Color tokens — one source, three consumers

**Source of truth:** `packages/design-tokens/src/tokens.ts` and its CSS twin
`packages/design-tokens/src/tokens.css`. Nothing else defines a palette value.

- **Light mode:** clean white/warm-gray scale.
- **Dark mode:** deep navy/zinc (not pure black).
- **Primary:** warm coral `12 92% 58%` — *not* blue. Accent is golden orange
  `35 100% 50%`.

Values are stored as bare HSL fragments (`12 92% 58%`) so they can be consumed
as `hsl(var(--primary))`. Each consumer reads that one source differently:

| Consumer | How it reads the tokens |
| --- | --- |
| `apps/web`, `apps/public`, `apps/embed` | `globals.css` does `@import "@vox-pop/design-tokens/tokens.css"`; Tailwind v3 resolves `bg-primary` etc. through the shared preset. |
| Canvas / JS at runtime | `tokens.ts` (`lightTokens`/`darkTokens`), or `getComputedStyle` — see "Canvas and CSS Variables" below. |
| `apps/mobile` | **Generated.** `apps/mobile/scripts/generate-theme.mjs` reads `tokens.ts` and emits `src/styles/tokens.css` (a Tailwind v4 `@theme` block) plus `src/theme.generated.ts` (hex, for props that take a JS color). |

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

### Breathing Glow
**Trigger:** `data-recording="true"` attribute.
**Description:** A red, breathing box-shadow animation used to indicate an active recording state. It is applied to containers (e.g., in `FocusLayout`) to provide a clear visual cue that the application is currently capturing audio.
**Implementation:** Defined in `globals.css` as `@keyframes breathing-glow` and applied via the `[data-recording="true"]` selector.

### Mobile Dashboard Navigation (Workspace register)

Workspace-register only — the dashboard at `/dashboard` on mobile (`< md`). Built on framer-motion (already a dependency); see `specs/frontend-patterns.md` § Mobile List ↔ Detail Layout for the mechanics.

- **List ↔ detail panes** (`WorkspaceLayout`): the detail pane slides in over a still-mounted list via `AnimatePresence` (paired enter/exit), and can be **swiped right to dismiss** (drag follows the finger; commits past the distance/velocity thresholds in `config/timing.ts` `GESTURE`). Slide duration is `ANIMATION.PANE_SLIDE_MS`, easing `cubic-bezier(0.4,0,0.2,1)`.
- **Bottom nav** (`MobileBottomNav`): an animated active indicator slides between tabs via a shared `layoutId` (spring); icons give `whileTap` scale feedback; tapping fires a short `navigator.vibrate(8)` haptic (guarded — no-op where unsupported).
- **Reduced motion:** honored per-component via framer-motion `useReducedMotion()` — drag disabled, slides become opacity crossfades, the nav indicator moves instantly. There is no global `prefers-reduced-motion` CSS guard; do not rely on one.

## 4. Dashboard Controls

To maintain a consistent and high-density view across both mobile and desktop environments, dashboard controls should follow this pattern:

*   **Unified Component:** Use a single control component for both mobile and desktop layouts. That component is `ListControls` (`components/layout/ListControls.tsx`) — the middle tier of the panel composition described in §7. (This section previously named `DashboardControls`, which was never wired up and has been deleted.)
*   **Filtering:** Use a dropdown (`Select`) component for filtering options instead of multiple buttons. This conserves space on mobile screens and provides a clean interface on desktop.
*   **Search:** Search is **not** part of this row — it lives in `PanelHeader` (§7), right-aligned. `ListControls` is a `justify-end` row of selects only.

## 5. Branding: Two Dots

The Vox Pop brand identity is built around **two dots** — representing two people in async conversation. The dots are disconnected (async, not real-time) but paired, like the circles of a phone handset or tin cans on a string.

### Visual Metaphor

The two dots are the UI. On the public prompt page (`/@handle/promptId`), the page **is** the brand:
- **Top dot**: Listen to the prompt (audio playback with progress ring)
- **Bottom dot**: Record your reply (mic → recording → send)
- **Connection line**: Prompt title and author between the dots

### Animation Sequence

1. **Entry**: Two dots slide in from opposite sides (top-left, bottom-right) and settle vertically
2. **Auth mode**: Dots shrink to 64px icon size, dial pad appears in the connection area between them — reframing sign-up as "dialing in"
3. **Success — Dots Merge**: After a successful reply, both dots fade/scale out and a single larger "merged dot" (1.3× size) springs in at center. This represents the prompter and replier being aligned/connected. The merged dot shows:
   - Brief checkmark "Sent!" (1.5s)
   - CTA: "Create your profile" for new users, or "Reply sent" for returning users
   - Below: "See more from @{handle}" link
   - "Send another reply" resets back to the two-dot state

### URL Scheme

- `/@brad` — Public profile (user's prompts)
- `/@brad/prompt-slug` — Public prompt page (two-dots layout)
- `/@brad:@sara` — Private DM thread (authenticated, never shared publicly)

The **colon** (`:`) is a brandable URL delimiter unique to Vox Pop — two dots, two people, async connection. Future work: explore using symbols in URLs to distinguish public posts/replies vs DMs.

### Components

- `DotMark` (`packages/embed-ui/src/components/DotMark.tsx`) — The **single, register-agnostic** circle primitive. `variant` × `tone` API. Used across public pages, embed, the new-prompt page, and the dashboard reply detail. Replaced the legacy `components/ui/Dot.tsx` everywhere (that file is now deleted).
- `DotPair` (`packages/embed-ui/src/components/DotPair.tsx`) — Spatial arrangement primitive. Vertical column (listen · between · reply). An `orbit` variant shipped in PR #301 and was removed as dead code.
- `TwoDotsAuthContext` — Shared state bus: auth gate, merge state, reCAPTCHA verifier.
- `ListenDot` — Audio playback UI (progress ring, play/pause, `HairlineRipple`). Register-agnostic; the dashboard reply detail reuses it inside a `DotMark`, passing optional `mediaSession` for lockscreen controls.
- `HairlineRipple` (`packages/embed-ui/src/components/HairlineRipple.tsx`) — The production audio visualizer: concentric hairline rings on a heartbeat cadence, accelerating with amplitude. Honors `prefers-reduced-motion`. Replaced `RadialBlob` (PR #563). Also used standalone as the "now playing" micro-ripple on dashboard reply rows.
- `ReplyDot` — Recording state machine (idle → recording → review → send → success).
- `MergedDotSuccess` — Editorial success layout (merged DotMark + serif line + secondary actions).
- `AuthGate` — Phone OTP flow (phone entry → OTP verification).
- `AuthGateSheet` — Bottom-sheet wrapper around `AuthGate` used on the editorial prompt page.
- `TwoDotsLayout` — Legacy vertical composition. **Retired and deleted**. Embed and card viewports have been fully migrated to use the modular `PublicPrompt.tsx` responsive layouts.

### Canvas and CSS Variables

The Canvas API cannot resolve CSS variable references like `hsl(var(--primary))`. When using Canvas (e.g., `AudioVisualizer`), resolve CSS variables at runtime:

```typescript
const raw = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
const color = `hsl(${raw})`; // "12 92% 58%" → "hsl(12 92% 58%)"
```

Alternatively import `lightTokens`/`darkTokens` from `@vox-pop/design-tokens/tokens`,
which holds the same fragments without needing a layout pass. On React Native
there is no `getComputedStyle`: use `themeFor()` from
`apps/mobile/src/theme.generated.ts`, or `useCSSVariable` from `@/tw` to read a
variable out of the react-native-css store.

## 6. General Styling Rules

- **Text sizes**: Use standard Tailwind only (`text-xs`, `text-sm`, `text-base`, `text-lg`). Never use `text-[Npx]`.
- **Colors**: Use CSS variables via Tailwind (`text-primary`, `bg-success`, `text-destructive`, `bg-warning`). Never hardcode colors like `text-green-600` or `bg-red-500`, and never write a raw hex literal in a component.
  - **On mobile** the same class names work — that is the point of the generated `@theme` block, so a class lifted from `apps/web` resolves unchanged. Import the wrapped primitives from `@/tw` (plain `react-native` exports ignore `className`). When an API demands a JS color string rather than a class — `tabBarActiveTintColor`, a lucide icon `color` — use `themeFor(useColorScheme())` from `@/theme.generated`, not a literal.
- **Z-index layers**: 10 (panels), 20 (side overlays), 30 (sticky headers, mobile panes), 40 (sidebars), 50 (modals/dialogs/dropdowns).
- **Panel headers**: Always `h-12` with `PanelHeader` component.

## 7. Dashboard Panel Composition

The two-pane dashboard layout (Replies / Performance / People tabs) uses a fixed three-tier composition for every list panel. All three primitives live in `apps/web/src/components/layout/`.

```
┌──────────────────────────────────────────┐
│ TITLE (Arvo small-caps)        [actions] │  ← PanelHeader  (h-12 sticky)
├──────────────────────────────────────────┤
│ [🔍 Search…]              [sort/filter]  │  ← PanelControls  (px-4 py-2)
├──────────────────────────────────────────┤
│ panel-specific extras (count / chips)    │  ← optional sibling rows
├──────────────────────────────────────────┤
│ DashboardListRow                         │  ← scrollable content
│ DashboardListRow                         │
└──────────────────────────────────────────┘
```

### PanelHeader

- Fixed `h-12`, sticky, Arvo small-caps title (`font-heading font-bold uppercase tracking-[0.08em] text-[0.8125rem]`). The custom `text-[0.8125rem]` and `tracking-[0.08em]` here are the one sanctioned exception to the "no arbitrary text sizes" rule in §6 — they're tokenized in the component, not duplicated by callers.
- Title is a **noun**: `"Inbox"`, `"Performance"`, `"People"` for list panels; `"Reply Detail"`, `"Contact"`, `"Prompt"` for detail panels. The actual record title (handle / prompt title) sits in the body, never in the chrome.
- The `right` slot should NOT carry the panel's primary filter/sort affordance. Those go in `PanelControls`. Keeping `PanelHeader.right` empty (or for rare cases like a single icon action) preserves the "one row of chrome under the title" rhythm across all three tabs.

### PanelControls

- Single source of truth for the controls row: `px-4 py-2 border-b border-border/50 flex items-center gap-2`.
- Search input always on the left with `flex-1`; per-panel affordance on the right. The right affordance is:
  - **Replies:** `<Select>` "View" dropdown (`h-8 w-32`) composing the (status × readStatus) matrix into Unread / Live / Archived / All
  - **Performance / People:** `<Select>` dropdown for sort (`h-8 w-40`)
- The per-panel search + filter/sort inputs are fully wired (Replies → server-side reply search + View filter; Performance / People → client-side search + sort). `PanelControls.tsx` is just the shared container; each panel supplies its own inputs as children.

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

- Renders as `<div role="button" tabIndex={0}>` so internal interactive elements (Links, action menus, play buttons) nest cleanly. Keyboard activation via Enter/Space.
- Padding `px-4 py-3`, border `border-b border-border/50`, slot gap `gap-3`.
- Selection treatment: `bg-accent/15` + `border-l-primary` on a 2px left rail. A `border-l-2 border-l-transparent` baseline always reserves the 2px so layout doesn't shift when state flips.
- Hover (interactive rows only): `bg-accent/10` — deliberately lighter than the selected tint, so a hovered row never outweighs the selected one.

> **Tints, never the raw `--accent`.** In this system `--accent` is the brand
> golden orange (`35 100% 50%`), not the muted highlight shadcn's `bg-accent`
> normally denotes. Filling a row with it puts `text-muted-foreground` metadata
> at **2.16:1** — selecting a row made it *less* legible than leaving it alone
> (audit finding **D7**). Pairing `text-accent-foreground` is not the escape
> hatch: white on this accent measures **2.20:1**. Measured against
> `--surface-raised` (the list-pane background), `muted-foreground` contrast:
>
> | background | light | dark |
> |---|---|---|
> | unselected baseline | 4.76 | 6.99 |
> | `bg-accent/10` (hover) | 4.38 | 5.85 |
> | `bg-accent/15` (selected) | 4.22 | 5.28 |
> | `bg-accent` (before) | **2.16** | **1.35** |
>
> Dark mode was the worse offender at 1.35:1 — effectively unreadable.
> Selection still sits a little under the 4.5 AA line in light mode, because
> `--muted-foreground` on plain white is only 4.76 to begin with; closing that
> last gap means darkening the token, which is a separate, app-wide change.
>
> The 2px `border-l-primary` rail — not the fill — is what actually signals
> selection, which is why a light tint is sufficient.
- Emphasis variants:
  - `default` — normal row
  - `subtle` — `opacity-60` for archived/inactive
  - `unread` — `bg-muted/50` background; selection still wins over unread

### Filter chips

Active-filter chips below the controls row use the `RemovableChip` primitive (`apps/web/src/components/ui/removable-chip.tsx`), which wraps shadcn `Badge variant="secondary"` with an inline `X` icon. Same height, radius, and type scale as every other badge in the dashboard — no custom chip styling per panel.

### What NOT to do

- Don't render filter or sort controls in `PanelHeader.right`. That asymmetry (chrome in two rows on one tab, one row on the others) is what the audit before #424 was about.
- Don't bake panel-specific styling into `DashboardListRow`. Pass it via `className` or, if it's a reusable state, lift it into a new `emphasis` variant (as we did for `unread`).
- Don't override the primitive's text scale inside `metaLine`. The wrapper provides `text-xs text-muted-foreground`; if a row needs a bigger font there, the design needs rethinking, not a `text-sm` override.

## 8. Dashboard Information Density
- **Lists and Rows**: Standardize information density across all lists using `DashboardListRow` to ensure equal visual weight, hover interactions, and uniform borders.
- **metaLine**: Always standardize secondary text formats within `metaLine`. Use `·` (middle dot, wrapped in `<span aria-hidden="true">·</span>`) for separation.
- **Status Badges**: Use the shared `StatusBadge` primitive (`apps/web/src/components/ui/StatusBadge.tsx`) for `active` / `archived` indicators on prompt rows. It wraps shadcn `Badge variant="secondary"` with the standard `text-[10px] uppercase tracking-wider` treatment, so panels never reach for the raw class strings. Reach for `Badge` directly only when introducing a genuinely new status that doesn't fit the pattern — and lift the new variant into `StatusBadge` the second time it's used.
- **Separators**: Use standard shadcn `<Separator />` for dividers instead of manually styled `div` tags (`<div className="h-px bg-border" />`) within focus cards like the Settings page.
