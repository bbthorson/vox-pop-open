# Specification: Live source consumption for local package development

> **ARCHIVED 2026-08-22 — implemented, kept for the reasoning.** Moved out of
> `specs/drafts/` because it was finished on 2026-07-21 and a shipped spec sitting
> in drafts reads as pending work. Renamed from `dx-tsconfig-path-mapping.md`:
> that name described Approach B (source path-mapping), which § 3 explicitly did
> **not** take — what shipped was per-package `watch` scripts behind a
> `dev:packages` aggregator, which is live-source consumption, not path mapping.

Status: **Implemented 2026-07-21 (Approach A).** Refreshed the same day against the
current package layout — the original draft referenced `@vox-pop/shared`,
`@vox-pop/core`, `apps/core-api`, and `apps/relationships`-as-consumer, none of
which describe the tree anymore. Addresses Architecture Drift #3 in
`docs/tech-debt.md`.

> **What shipped:** a `watch` script on each of the five `dist/`-built packages
> (using each one's own compiler — `tsc --watch` for the four tsc packages, `tsup
> --watch` for `@vox-pop/shared`), a root `dev:packages` aggregator
> (`concurrently`), and that aggregator wired as a fourth process into `dev:stack`
> alongside `bff`/`web`/`public`. Approach B (source path-mapping) was **not**
> taken — see § 3.

---

## 1. Problem & Context

Several workspace packages are consumed through their **built `dist/`** (their
`main`/`types` point there), and those dirs are gitignored. Editing a package's
source does not update what a downstream app sees until it's rebuilt.

The `pretypecheck` / `predev:stack` `build:packages` hook (landed 2026-07-18)
already fixes the *batch* case: `npm run typecheck` and `npm run dev:stack` rebuild
packages in dependency order first, so they can't read a stale `dist/`. **What's
still open** is the *live* case: editing a package's source **while `dev:stack` is
already running** keeps serving the old `dist/` until restart, because nothing
watches.

### Current package layout (verify before editing — this drifts)

| Package | Scope | Consumed as |
|---|---|---|
| `packages/shared` | `@vox-pop/shared` | `dist/` — **dual CJS/ESM** (`dist/cjs/index.cjs`, conditional `exports`) |
| `packages/ui` | `@vox-pop/ui` | `dist/` (single build) |
| `packages/brand-ui` | `@vox-pop/brand-ui` | `dist/` (single build) |
| `packages/design-tokens` | `@vox-pop/design-tokens` | `dist/` (single build) |
| `packages/hosted` | `@vox-pop/hosted` | `dist/` (single build) — BFF-side only |
| `packages/bff-client` | `@vox-pop/bff-client` | **source already** (`main: index.ts`) — not in scope |
| `packages/web-auth` | `@vox-pop/web-auth` | **source already** (`main: index.ts`) — not in scope |

Downstream apps that consume the `dist/`-built packages: `apps/web`,
`apps/vox-pop-api` (the BFF; `tsx` in dev, esbuild for prod), `apps/embed`,
`apps/public`, `apps/marketing`. (`apps/mobile` is the new Expo scaffold and does
not consume these web packages.)

---

## 2. Two approaches — pick one

Drift #3 is a **decision**, not just an implementation. The two candidates differ
in blast radius.

### Approach A — watch each package's `dist/` during dev (implemented)

Run each package's own compiler in **watch mode** alongside the app dev servers, so
`dist/` is kept fresh continuously instead of once at startup. Sources still
resolve through `dist/` — nothing about *how* packages resolve changes, only
*when* `dist/` is rebuilt.

> **Not literal `tsc -b --watch`.** A solution-style build (`tsc -b`) would need
> `composite: true` + project references on every package tsconfig, and — the
> blocker — `@vox-pop/shared` builds with **tsup** (dual CJS/ESM), which `tsc -b`
> can't produce. So Approach A ships as **per-package watchers in each package's
> native tool**: `tsc --watch --preserveWatchOutput` for `design-tokens` / `ui` /
> `brand-ui` / `hosted`, `tsup --watch` for `shared`. Each keeps producing exactly
> what production consumes.

Mechanics: a `watch` script per package → a root `dev:packages` that runs all five
under `concurrently` → `dev:packages` added as a process in `dev:stack`'s
`concurrently` group. `predev:stack`'s one-shot `build:packages` still runs first,
so a complete ordered build exists before any consumer starts; the watchers then
keep it current.

- **Pro:** zero bundler/resolver config change; `@vox-pop/shared`'s dual-build
  `exports` untouched.
- **Con — consumer pickup differs by runtime, verified 2026-07-21:**
  - `apps/web` / `apps/public` (`next dev`) watch the symlinked workspace `dist/`
    in their module graph, so a watcher rebuild **HMRs the browser** — the primary
    win (edit a token/component, see the dashboard update). This is the path the
    § 4 verification exercises.
  - The BFF (`tsx watch`, v4.22) **ignores `node_modules` by default**, so it does
    *not* auto-restart when `@vox-pop/shared` / `@vox-pop/hosted` `dist/` changes.
    But the dist is now fresh, so a BFF restart (or any save in its own `src/`)
    picks up the new package code with **no manual `build:packages`** — still a
    strict improvement over the stale-until-rebuilt status quo.
- **Cost:** five extra long-lived watch processes in the dev stack.

### Approach B — path-map package scopes to source

Point each consumer's `tsconfig` `paths` at the package's `.ts` entry and add the
scopes to Next.js `transpilePackages` so it compiles them on the fly.

`apps/web/tsconfig.json`:

```jsonc
"paths": {
  "@/*": ["./src/*"],
  "@vox-pop/ui": ["../../packages/ui/src/index.ts"],
  "@vox-pop/ui/*": ["../../packages/ui/src/*"],
  "@vox-pop/brand-ui": ["../../packages/brand-ui/src/index.ts"],
  "@vox-pop/brand-ui/*": ["../../packages/brand-ui/src/*"],
  "@vox-pop/design-tokens": ["../../packages/design-tokens/src/index.ts"]
  // NOTE: do NOT naively map "@vox-pop/shared" — see the wrinkle below.
}
```

`apps/web/next.config.*`:

```javascript
transpilePackages: ['@vox-pop/ui', '@vox-pop/brand-ui', '@vox-pop/design-tokens'],
```

- **Pro:** truly instant HMR — no rebuild step at all for the mapped packages.
- **Con — the `@vox-pop/shared` wrinkle:** it ships a **dual CJS/ESM** build
  with conditional `exports`. Mapping it straight to `index.ts` bypasses that
  resolution, and the same mapping has to be reproduced for *every* consumer,
  including the BFF's `tsx`/esbuild path — not just `apps/web`. This is where the
  original draft's "just add paths" underestimated the work.
- **Con:** per-consumer config that must be kept in sync (`apps/web`, BFF,
  `apps/embed`, `apps/public`, `apps/marketing`), each with its own bundler.

---

## 3. Decision — Approach A (shipped)

**Chose Approach A** (per-package watchers). It closes the live-edit gap with no
resolver/bundler surface area and sidesteps the `@vox-pop/shared` dual-build
entirely. Approach B buys instant-vs-near-instant HMR for the web consumers at the
cost of dual-build-aware path config replicated per consumer (web, BFF, embed,
public, marketing) — not worth it for a "low urgency" DX item. **Revisit B only if
the watch-rebuild latency, or the BFF's node_modules-ignore gap (§ 2), turns out to
be a felt pain.**

---

## 4. Verification Plan

1. Boot the stack: `npm run dev:stack`.
2. With it running, edit a presentational token/style in `packages/ui` or
   `packages/design-tokens` (e.g. tweak a Tailwind class or a label).
3. Confirm the dashboard hot-reloads the change **without** running any terminal
   command or restarting the stack.
4. Edit a type in `packages/shared/types/views.ts` and confirm downstream
   type-checking (`apps/web`, the BFF) sees it without a manual rebuild.
