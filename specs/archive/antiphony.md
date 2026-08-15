# Antiphony — Open-Source Call-and-Response Infrastructure

> **Status:** Planning (2026-06-25). Naming + boundary decided; rename not yet started.
> **Scope:** Rebrands the open-core *backend service* (today "Vox Pop Core" / `bbthorson/vox-pop-core`)
> into a product-neutral, standalone project named **Antiphony**. The Vox Pop *applications*
> (inbox, public capture, embed, telephony, marketing) keep their names and become *consumers*
> of Antiphony — as does the forthcoming **Bardcast** product.

## What Antiphony is

Antiphony is the open-source infrastructure for **call-and-response (audio-based) products**:
the canonical record store, hydration model, and public REST/AT-Protocol surface for capturing
prompts and audio replies. It is the Tier-1 "core" of the three-tier topology in
[`data-separation.md`](./data-separation.md), extracted so it can stand alone and back more than
one product.

The motivation is concrete: **Bardcast** (a new product) needs the same capture/reply
infrastructure, and we'd rather depend on a standalone, neutrally-named service than fork or
entangle Vox Pop-specific code. Antiphony is that service.

```
                  ┌─────────────────────────────┐
                  │   Antiphony (open source)    │
                  │   call-and-response backend  │
                  │   apps/core-api + core +     │
                  │   shared (+ lexicons)        │
                  └──────────────┬──────────────┘
            consumes             │             consumes
        ┌────────────────────────┼────────────────────────┐
        ▼                        ▼                         ▼
   Vox Pop apps            Bardcast (new)            self-hosters
 (inbox, public,
  embed, telephony)
```

## Naming

| Thing | Before | After |
|---|---|---|
| Project / brand | Vox Pop Core | **Antiphony** |
| Public GitHub repo | `bbthorson/vox-pop-core` | `bbthorson/antiphony` (rename in place — GitHub auto-redirects) |
| npm scope (infra pkgs only) | `@vox-pop/*` | `@antiphony/*` |
| Deployable service | `apps/core-api` (`@vox-pop/core-api`) | `@antiphony/api` |
| Domain logic pkg | `@vox-pop/core` | `@antiphony/core` |
| Schemas/types pkg | `@vox-pop/shared` | `@antiphony/shared` |
| App Hosting backend | `vox-pop-core-api` (on `vox-pop-simple`) | new backend on a new project (backends can't be renamed) |
| Reference deploy domain | `api.voxpop.phonicfactory.com` | TBD (e.g. `api.antiphony.dev` or `api.antiphony.phonicfactory.com`) |

**Vox Pop production keeps running on `api.voxpop.phonicfactory.com` against `vox-pop-simple`
throughout.** Antiphony's renaming does not move Vox Pop's prod data — see Infrastructure below.

## Package & repo boundary

The open mirror today carries seven subtree prefixes (the `SUBTREES` list in
[`sync-public-core.yml`](../.github/workflows/sync-public-core.yml)). Only the infrastructure
triangle is Antiphony. The rest is Vox Pop client UI that `core-api` never imports
(verified: `apps/core-api/package.json` depends only on `@vox-pop/core` + `@vox-pop/shared`).

| Prefix | Today | Antiphony? | Disposition |
|---|---|---|---|
| `apps/core-api` | `@vox-pop/core-api` | ✅ **yes** — the deployable | → `@antiphony/api` |
| `packages/core` | `@vox-pop/core` | ✅ **yes** — domain logic | → `@antiphony/core` |
| `packages/shared` | `@vox-pop/shared` | ✅ **yes** — Zod schemas/types | → `@antiphony/shared` |
| `lexicons/` | AT Protocol JSON | ⚠️ **pending** — see "Public protocol" | → `antiphony.*` namespaces if yes |
| `apps/embed` | `@vox-pop/embed` | ❌ no — Vox Pop iframe client | stays `@vox-pop/*`; leaves the Antiphony repo |
| `packages/embed-ui` | `@vox-pop/embed-ui` | ❌ no — Vox Pop UI | stays `@vox-pop/*`; leaves the Antiphony repo |
| `packages/design-tokens` | `@vox-pop/design-tokens` | ❌ no — Vox Pop design system | stays `@vox-pop/*`; leaves the Antiphony repo |

The Vox Pop *application* packages (`@vox-pop/web`, `@vox-pop/ui`, `@vox-pop/bff-client`,
`@vox-pop/web-auth`, `@vox-pop/hosted`, telephony, public, marketing) are untouched — they keep
the `@vox-pop/*` scope and simply import `@antiphony/*` instead of `@vox-pop/{core,shared}`.

**Open question (confirm before the package rename):** `apps/embed`, `packages/embed-ui`, and
`packages/design-tokens` are currently open-sourced in the mirror. Pulling them out of the
Antiphony repo means deciding where they live: (a) back to private, (b) their own Vox Pop open
mirror later, or (c) leave them in the mirror short-term and carve later. Recommendation: **(c)**
— keep them in the mirror initially so the embed Firebase Hosting deploy keeps working, and carve
them out as a follow-up once Antiphony's own deploy is green. This keeps the rename reversible.

### Public protocol (lexicons)

Antiphony is "infrastructure for call-and-response products," and the AT Protocol lexicons are the
wire contract for that infrastructure — so they most naturally belong to Antiphony (renamed to an
`antiphony.*` NSID namespace). This is the heavier of the two scope choices (NSID renames ripple
into every record `$type`, federation peers, and stored data), so it is tracked as a **separate
decision** from the service rename. Default lean: **yes, eventually**, but land the service rename
first and treat the lexicon namespace migration as its own phase.

## Infrastructure: new Firebase project as a reference deploy

Antiphony gets a **new, separate Firebase project** as a clean reference / self-host deployment.
This is *non-destructive*:

- **Vox Pop production stays on `vox-pop-simple`.** core-api shares `vox-pop-simple`'s Firestore,
  Auth, and Storage with the dashboard/embed/marketing today. We are **not** migrating that data.
  Vox Pop continues to deploy core-api from the renamed repo against `vox-pop-simple` exactly as
  now (the `apphosting.yaml` env still points `GCLOUD_PROJECT: vox-pop-simple`).
- **The new project is a fresh, empty reference deployment** proving Antiphony stands alone, and
  the deployment Bardcast (and self-hosters) can model their own off of. It needs its own Secret
  Manager entries (`ADMIN_SERVICE_ACCOUNT_JSON`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`,
  `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `SYSTEM_AUTH_TOKEN`, `ALLOWED_ORIGINS`) and its own
  App Hosting backend wired to `bbthorson/antiphony`.

This means **two App Hosting backends consuming the same repo**: Vox Pop's existing
`vox-pop-core-api` (on `vox-pop-simple`) and Antiphony's new reference backend (on the new
project). The repo's `apphosting.yaml` is the Vox Pop config; the reference deploy overrides
project-specific env at the backend level (or via a separate apphosting profile) — exactly the
"self-hosters fork or override this file" path the current `ALLOWED_ORIGINS` comment anticipates.

## Migration plan (phased)

### Phase 0 — Administrative pre-work (no code; do these first)

Safe, reversible, parallelizable. None of these touch Vox Pop production.

1. **Reserve the npm scope.** Done 2026-06-25 — free org `antiphony` created on npmjs.com, so
   `@antiphony/*` is secured. (Publishing happens in Phase 2; CI automation token deferred.)
2. **Decide Antiphony's domain.** If it gets its own apex (e.g. `antiphony.dev`), register it now
   to absorb DNS/cert lead time. If it lives under `phonicfactory.com`, nothing to buy.
3. **Create the new Firebase project** — done 2026-06-25: project ID `antiphony-core`, display
   name "Antiphony" (`antiphony` and short variants were globally taken). Billing (Blaze) linked.
   APIs enabled (Firestore, Storage, Secret Manager, Identity Toolkit, App Hosting + Cloud
   Run/Build). Firestore `(default)` DB created in `us-east4` (Native, free tier) to match the prod
   App Hosting region. Storage bucket / Auth providers / secrets / App Hosting backend deferred to
   Phase 4 (they depend on the chosen domain + renamed repo). Data stays empty — reference deploy.
4. **Pre-create Secret Manager entries** in the new project (the five secrets listed above) so the
   backend wiring in Phase 4 is unblocked. Values can be placeholders until cutover.
5. **(Optional) Reserve the GitHub repo name mentally** — the rename itself rides with Phase 3
   because GitHub redirects make it safe to do alongside the workflow update.

### Phase 1 — This spec + naming lock

This document. Confirm the open questions (embed/UI disposition, lexicon namespace timing).

### Phase 2 — npm scope rename (`@vox-pop/{core,shared,core-api}` → `@antiphony/*`)

Rename the three infra packages and rewrite every reference. Reference surface mapped 2026-06-25
(counts exclude `node_modules`/`dist`/`.next`):

**Key finding — two import mechanisms for `shared`:** it is imported both as the npm name
`@vox-pop/shared` (31 refs / 18 files) **and** via a bare tsconfig path alias `shared/*`
(**165 refs**) that resolves straight to `packages/shared/*`. `core` has no bare alias — it is
always scope-named (`@vox-pop/core` 81 refs / 50 files, plus `@vox-pop/core/*` tsconfig aliases).
`@vox-pop/core-api` is small (8 refs / 7 files). **The bare `shared/*` alias is internal and
unpublished — leave it as `shared/*`** (renaming 165 refs is pure churn/risk; the scope rename
only needs the *publishable* name + scope-carrying aliases).

The edit set:

- **A. Package identity (3 manifests).** `name` → `@antiphony/{shared,core,core-api}`. `core` +
  `shared` become **published libraries** (drop `private: true`, add
  `"publishConfig": { "access": "public" }`; existing `main`/`types` → `dist` are enough to start,
  add an `exports` map only if external consumers need subpaths). **`core-api` stays
  `private: true`** — it's the deployable Hono app, not an npm library; Bardcast consumes
  `@antiphony/{core,shared}` and either calls the deployed HTTP API or runs its own core-api.
- **B. Dependency declarations (11 `package.json`s).** Replace `@vox-pop/{core,shared,core-api}`
  dep keys with `@antiphony/*` in: `packages/{core,shared,web-auth,hosted,web-api}`, `functions`,
  `apps/{core-api,web,public,embed,relationships}`.
- **C. Import statements.** `@vox-pop/core-api`→ (8/7), `@vox-pop/core`(+`/*`)→ (81/50),
  `@vox-pop/shared` package-name style → (31/18). Leave bare `shared/*` (165) untouched.
- **D. tsconfig path aliases (scope-carrying only).** `@vox-pop/shared/*` → `@antiphony/shared/*`
  (root `tsconfig.json`); `@vox-pop/core/*` → `@antiphony/core/*` in
  `apps/{core-api,public,web}` + `packages/{hosted,web-api,web-auth}` tsconfigs. Leave bare
  `shared/*` aliases.
- **E. ESLint.** `packages/core/eslint.config.mjs` banned-import group names `@vox-pop/core-api`
  (line ~41) — update to `@antiphony/core-api`. The other `@vox-pop/*` *app* names in that list
  stay (those apps keep their scope). **Out of scope:** the custom `vox-pop` ESLint *plugin* and
  its rule names (`vox-pop/no-success-envelope-extras`, etc.) — that's Vox Pop tooling, not an npm
  scope.
- **F. Public mirror coordination (CRITICAL — sync-safety).** The mirror's **root**
  `package.json` `build` script hardcodes `-w @vox-pop/core -w @vox-pop/shared -w
  @vox-pop/core-api` (per `docs/4b-carveout-runbook.md`). It is **not** synced, so the rename
  breaks the next core-api deploy unless coordinated. **Hardening: before the rename, change that
  mirror build script to use workspace *paths*** (`-w apps/core-api -w packages/core -w
  packages/shared`), which is name-agnostic and immune to the rename. The sync auto-regenerates
  the mirror lockfile + root `apphosting.yaml`; verify both after.

**Sequencing:** (1) harden the mirror root build script to path-based `-w` and confirm a green
deploy; (2) one **atomic** PR on private master for A–E (master is never half-renamed) — run
`npm run typecheck && npm run lint && npm run test` across all workspaces; (3) merge → sync fires
→ confirm the post-deploy smoke probe + core-api rollout; (4) `npm publish` of
`@antiphony/{core,shared}` is its own follow-up step (needs a CI automation token) — that is the
deliverable that actually makes the infra consumable by Bardcast.

This phase is independent of the domain and the repo rename (Phase 3), so it can go first.
**Status: DONE** — landed as PR #674 (rename) on master.

### Phase 2.5 — Publish-readiness (subpath `exports`)

Make the infra packages installable from npm. Split into two steps by risk, because they are not
equal:

- **`@antiphony/shared` — low-risk, DONE first.** Its `dist/` already flattens cleanly
  (`dist/index.js`, `dist/types/*.js`, `dist/errors/index.js`, …), so it just needed: drop
  `private`, add `publishConfig.access: public`, `files: ["dist"]`, and a subpath **`exports`**
  map (`.`, `./types/*`, `./errors`, `./nsid`, `./api-codecs`, `./observability[/report-error]`,
  `./utils`). The map is backward-compatible — `.` mirrors the old `main`, so the only
  node_modules consumer (`functions`, via the `bundled-shared` `require()`) is unaffected, and
  internal source imports go through the **bare `shared/*` tsconfig alias** (not node `exports`),
  so the load-bearing ESM-source / dist / single-zod-instance setup (now the dual-build in
  `packages/shared/tsup.config.ts`; originally a CJS-dist marker) is untouched. Verified: `npm pack` ships
  dist-only (no source), all 13 export subpaths resolve via Node, and the **zod-instance canary**
  (`@antiphony/core-api`'s `gen:openapi` + 430 tests) stays green.

- **`@antiphony/core` — deferred (higher-risk, low payoff today).** core is *nearly empty* (its
  barrel only re-exports `atproto-lexicon` + `auth-port`), and its `tsc` build emits **nested**
  `dist/core/index.js` because it pulls shared *source* in via **70 bare `shared/*` imports**.
  Publishing it cleanly requires converting those 70 imports to `@antiphony/shared[/*]` *package*
  imports (so the build resolves shared as an external dep and flattens to `dist/index.js`), plus
  a `tsconfig.build.json` and likely the same `type:module` + CJS-marker treatment shared uses —
  all of which brush against the zod-instance arrangement. Do this as its own careful PR when core
  has enough substance to be worth consuming, or when Bardcast actually needs it.

- **✅ PUBLISH GATE CLEARED — dual ESM/CJS build shipped (resolves Gemini #675 HIGH).**
  `@antiphony/shared` now emits a true dual package via **`tsup`** (`packages/shared/tsup.config.ts`):
  ESM (`dist/esm/*.js` + `.d.ts`) + CJS (`dist/cjs/*.cjs` + `.d.cts`), conditional `exports`
  (`import`/`require`, types per condition), top-level `main`/`types` (→ CJS) for classic resolvers,
  and `typesVersions` for `node10`. `zod` stays `external` so a single zod instance crosses the
  boundary. The old `dist/package.json {"type":"commonjs"}` marker is **retired** — the explicit
  `.cjs` extension disambiguates CJS now. Verified end-to-end: `functions` (the CJS `require`
  consumer) typechecks + builds, core-api builds + `gen:openapi`, shared's 40 tests pass, and
  **`@arethetypeswrong/cli` reports "No problems found"** across node10 / node16-CJS / node16-ESM /
  bundler for every entry point. `@antiphony/shared` is now safe to `npm publish` (needs an npm
  automation token — the only remaining step).

**Internal import unification** (`shared/*` → `@antiphony/shared/*` across the ~130 non-core
consumers) remains optional cosmetic consistency — the `exports` map now makes it *possible*, but
it is not required for publishing and is not blocking anything.

The remaining step is the dual-build PR above, then the actual `npm publish` of `@antiphony/shared`
(needs a CI/automation token) — that is the deliverable that makes the contract package consumable
by **Bardcast**.

### Phase 3 — Repo rename + deploy-chain references

Rename `bbthorson/vox-pop-core` → `bbthorson/antiphony` in the GitHub UI (redirects keep the
deploy chain alive), then update hardcoded `vox-pop-core` references in
[`sync-public-core.yml`](../.github/workflows/sync-public-core.yml) (×2 URLs),
[`scripts/sync-public-core.sh`](../scripts/sync-public-core.sh),
[`post-deploy-smoke.yml`](../.github/workflows/post-deploy-smoke.yml),
[`notify-sync-failures.yml`](../.github/workflows/notify-sync-failures.yml), and the
[`4b-carveout runbook`](../docs/4b-carveout-runbook.md). Verify the `PUBLIC_REPO_TOKEN`
fine-grained PAT still resolves (PATs track repos across rename).

### Phase 4 — Antiphony reference deploy + DNS

Create the new App Hosting backend on the new project, wired to `bbthorson/antiphony`. Bind the
new project's secrets, set its own `ALLOWED_ORIGINS`, attach the Antiphony custom domain, and
confirm cert issuance + a green smoke probe.

### Phase 5 — Docs / copy

Update [`CLAUDE.md`](../CLAUDE.md), [`README.md`](../README.md), the public repo's README, the
docs site (`docs.phonicfactory.com`), and the API reference to describe Antiphony and the
"Vox Pop is built on Antiphony" relationship.

## Explicitly NOT happening

- **No Vox Pop production data migration.** `vox-pop-simple`'s Firestore/Auth/Storage stay put.
- **No rename of the Vox Pop apps.** inbox/public/embed/telephony/marketing keep `@vox-pop/*`.
- **No App Hosting backend "rename."** Backends can't be renamed; Antiphony gets a *new* backend.

## See also

- [`antiphony-data-model.md`](./antiphony-data-model.md) — the canonical data model: audio-embed
  lexicon, bsky-mirrored posts + StrongRef threading, platform-vs-app enrichment, label-based
  moderation, multi-tenant directional sharing. The "what the schemas should be" companion to this
  "how we extract it" doc.
- [`data-separation.md`](./data-separation.md) — the three-tier topology Antiphony is Tier 1 of.
- [`docs/4b-carveout-runbook.md`](../docs/4b-carveout-runbook.md) — the existing private→public
  sync mechanism the rename must keep working.
- `prod-domain-map` (internal memory note) — canonical Vox Pop production domains (unchanged by this work).
