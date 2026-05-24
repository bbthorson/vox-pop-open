# Phase 4b — Open-Source Carve-Out Runbook

> One-shot operational runbook for cutting `apps/core-api/`, `packages/core/`, and `packages/shared/` into the public repo at [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core).
>
> Read [`specs/decoupling-migration.md`](../specs/decoupling-migration.md) § Phase 4b for the strategic context. This file is purely the commands.

## Pre-flight

Before running, confirm:

- [ ] You're on `master` with no uncommitted changes (`git status` is clean).
- [ ] The license decision is in: MIT (LICENSE files present at root, `apps/core-api/`, `packages/core/`, `packages/shared/`).
- [ ] You've created the empty target repo at GitHub: <https://github.com/new>
  - Name: `vox-pop-core`
  - Visibility: **Public**
  - Initialize with: nothing (no README, no .gitignore, no LICENSE — the subtree split brings its own)
- [ ] You have push access to the new repo (`gh auth status` shows you logged in).

## Step 1 — Split each top-level directory into a temporary branch

`git subtree split` rewrites history so a subdirectory's commits become a flat top-level repo. We do this for each piece we want public, then merge them in step 2.

```bash
cd ~/Code/personal/vox-pop-simple
git checkout master
git pull

# Each command produces a new branch with subdir-as-root history.
git subtree split --prefix=apps/core-api -b 4b-split-core-api
git subtree split --prefix=packages/core -b 4b-split-pkg-core
git subtree split --prefix=packages/shared -b 4b-split-pkg-shared
```

## Step 2 — Stitch the splits into a fresh local repo

The public repo's layout is the same as our private one (`apps/core-api/`, `packages/core/`, `packages/shared/`), so the cleanest way is to build the public tree as a brand-new repo and merge each split into its target directory.

```bash
cd ~/Code/personal
git init vox-pop-core
cd vox-pop-core

# Initial empty commit so we have something for subtree to merge into.
git commit --allow-empty -m "chore: initial commit"

# Pull each split as a subtree at its target prefix.
git subtree add --prefix=apps/core-api ../vox-pop-simple 4b-split-core-api
git subtree add --prefix=packages/core ../vox-pop-simple 4b-split-pkg-core
git subtree add --prefix=packages/shared ../vox-pop-simple 4b-split-pkg-shared
```

## Step 3 — Add the public repo's top-level scaffolding

The split brought subdirectory contents but not a top-level `package.json`, `tsconfig.json`, or root README. Author those:

```bash
cd ~/Code/personal/vox-pop-core
```

Create the following root files (suggested minimal versions):

### `package.json`

```jsonc
{
  "name": "vox-pop-core",
  "private": false,
  "license": "MIT",
  "workspaces": ["apps/*", "packages/*"],
  "scripts": {
    "typecheck": "npm run typecheck --workspaces --if-present",
    "test": "npm run test --workspaces --if-present",
    "build": "npm run build --workspaces --if-present"
  }
}
```

### `tsconfig.json`

Copy the relevant root pieces from the private repo's `tsconfig.json` — strip references to `apps/web`, `apps/mobile`, `functions/`, etc. Keep the `paths` for `@vox-pop/core`, `shared`, and `@vox-pop/shared`.

### `.gitignore`

Adapt the private repo's `.gitignore` — drop entries for closed-source paths (`apps/web/.next/`, etc.).

### `README.md`

```markdown
# Vox Pop Core

> Open-source core of [Vox Pop](https://voxpop.com) — MIT-licensed Hono service hosting the `/api/v1/*` JSON API surface.

See [`apps/core-api/README.md`](./apps/core-api/README.md) for the architecture, dev loop, and deployment guide.
```

### `LICENSE`

Copy from the private repo's root LICENSE.

## Step 4 — Verify the public repo builds standalone

```bash
cd ~/Code/personal/vox-pop-core
npm install
npm run typecheck
npm run test
npm run build
```

If any of these fail with "Cannot find module @vox-pop/web/..." or similar, that's a sign a port pulled in a private dependency by accident. Track it down (`grep -r '@/' apps/core-api/src` is a quick check for apps/web aliases that leaked through), fix in the **private** repo, and re-run the split.

## Step 5 — Push to GitHub

```bash
cd ~/Code/personal/vox-pop-core
git remote add origin git@github.com:bbthorson/vox-pop-core.git
git branch -M main
git push -u origin main
```

## Step 6 — Set up the public repo's CI

A minimal GitHub Actions workflow that runs the verification suite from step 4 on every PR:

```yaml
# .github/workflows/ci.yml
name: CI
on:
  pull_request:
  push: { branches: [main] }
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm ci
      - run: npm run typecheck
      - run: npm run test -- --run
      - run: npm run build
```

Commit + push.

## Step 7 — Document the public-private feedback loop

The private repo (this one) needs a way to pull upstream public-repo changes back in. Two options, pick one and document in `specs/decoupling-migration.md`:

- **Workspace reference:** clone the public repo as a sibling of the private one; symlink `node_modules/@vox-pop/core` to `../vox-pop-core/packages/core`. Fastest inner loop. Brittle on CI.
- **Versioned publish:** publish `@vox-pop/core` and `@vox-pop/shared` to GitHub Packages from the public repo's CI; the private repo consumes them as normal npm dependencies. Slower but reproducible.

Recommend versioned-publish once contribution patterns settle; workspace-ref to start while the public repo is solo-developed by Brad.

## Step 8 — Lock in the cleanup

After the split is verified working:

```bash
cd ~/Code/personal/vox-pop-simple
git branch -D 4b-split-core-api 4b-split-pkg-core 4b-split-pkg-shared
```

The split branches were one-shot scratch refs.

## Editing discipline (read this first)

**ALWAYS edit on private master, never on the public repo.** The auto-sync mirror only goes private → public. If you commit to public directly:

- Public diverges from private; the next port PR's auto-sync may conflict.
- You'll need a manual `git checkout core-public/main -- <files>` reconciliation pass back into private (we did this once for Phase 4c — see commit `6faebbe` for the shape, and the `feedback_edit_on_private_only.md` memory).

The exceptions where editing on public is necessary (cosmetic, infrequent):
- Root-level scaffolding the carve-out doesn't bring (root `apphosting.yaml`, root `package.json` `start` script, CI workflow). These live only on public; the auto-sync doesn't touch them.

## Keeping the public repo in sync (production deploy path)

The `vox-pop-core-api` App Hosting backend deploys from **the public repo** (`bbthorson/vox-pop-core`), not from this private repo. The public repo's root has a self-contained `package-lock.json` that resolves the `apps/core-api` workspace cleanly; the private monorepo's hoisted lockfile causes App Hosting build failures when the backend's `rootDirectory` is set to a sub-app. See `docs/decoupling-migration.md` § Phase 4b for the deeper rationale.

Two ways to sync — the workflow handles 99% of cases automatically; the script is the manual fallback.

### Automatic (default): `.github/workflows/sync-public-core.yml`

Triggered on every push to `master` whose changes touch one of the three subtrees. Clones private (full history), `git subtree push` each subtree to per-prefix sync branches on the public remote, then clones public and `git subtree merge` each sync branch into `main`. App Hosting picks up the push and rebuilds `vox-pop-core-api`.

(Earlier this used `git subtree pull --squash` for cleaner public history, but it conflicted when a human had previously run the manual script. The current push+merge mechanism matches the script exactly so the two paths are interchangeable. Public history has slightly noisier merge commits as a result — acceptable trade-off.)

Setup (one-time):
1. Create a fine-grained PAT scoped to `bbthorson/vox-pop-core` with **`Contents: read/write`**.
2. On the private repo: Settings → Secrets and variables → Actions → New repository secret → name `PUBLIC_REPO_TOKEN`, value = the PAT.

Manual trigger: Actions → "Sync core to public mirror" → Run workflow.

### Manual fallback: `scripts/sync-public-core.sh`

Use when you need to force a sync (e.g., the workflow was disabled, or you want to verify locally before pushing). Requires a local clone of the public repo at `~/Code/personal/vox-pop-core/` (override with `VOX_POP_CORE_PATH=...`).

```bash
./scripts/sync-public-core.sh
```

Underneath, this is just:

```bash
git remote add core-public https://github.com/bbthorson/vox-pop-core.git  # one-time
# Subtree-push each prefix from the SUBTREES list. Current list (keep in
# sync with .github/workflows/sync-public-core.yml + scripts/sync-public-core.sh):
#   apps/core-api  apps/embed  packages/core  packages/shared
#   packages/design-tokens  packages/embed-ui
for prefix in apps/core-api apps/embed packages/core packages/shared packages/design-tokens packages/embed-ui; do
    branch="sync-${prefix//\//-}"
    git subtree push --prefix="$prefix" core-public "$branch"
done
# then in the public repo, subtree-merge each into main and push.
```

`git subtree push` is fairly heavy — it re-walks history every time. For frequent updates, switch to a `git filter-repo` based mirror script. Not needed yet at solo-developer cadence.

### Adding a new workspace package to the sync list

When you scaffold a new `packages/*` or `apps/*` that belongs in open-core, three places need updates **in lockstep** or rollouts will silently break (see post-mortem at the bottom of this file):

1. **Sync workflow + script** — append the new prefix to the `SUBTREES` list in both `.github/workflows/sync-public-core.yml` (where it's defined as an env-var string) and `scripts/sync-public-core.sh` (where it's defined as a bash array), and to the `paths:` filter on the workflow's `push:` trigger. Both files now handle first-time prefix bootstrap automatically (they fall back to `git subtree add` when `git subtree merge` finds no existing prefix in public main), so manual bootstrapping is no longer required — but the SUBTREES list update IS required.

2. **Public mirror's root `package.json` workspaces field** — only needed if the new package lives at a path the existing globs (`apps/*`, `packages/*`) don't cover. The current globs catch any new direct child of those dirs, so this is usually a no-op. Verify with `node -e "console.log(require('./package.json').workspaces)"` in the public clone.

3. **Public mirror's root `package-lock.json`** — must be regenerated after the new workspace package is synced, otherwise App Hosting's `npm ci` fails with `EUSAGE: Missing N packages from lock file`. Run `npm install --package-lock-only` in a local clone of the public repo, then commit + push. The auto-sync doesn't touch the lockfile.

Optional but worth considering: if the new package introduces deps that aren't needed at runtime for `apps/core-api` (e.g. a UI-only package), edit the public mirror's root `package.json` `build` script to skip building it. The current script enumerates exactly what core-api needs:

```json
"build": "npm run build -w @vox-pop/core -w @vox-pop/shared -w @vox-pop/core-api"
```

Adding a new UI package without thinking about this will pull its tsc-noEmit and vite-build steps into core-api's App Hosting build, where they may fail on transitive type-collisions even if they're fine in private's monorepo (different lockfile resolution).

### Files at the public repo root

The public repo has its own root-level scaffolding that is **not** part of any subtree sync. These files are the public mirror's responsibility to keep coherent with whatever's coming in via the synced prefixes. Forgetting to update one of them is the canonical cause of "rollout succeeded but the deployed container behaves wrong" failures (see post-mortem below).

| File | Purpose | When to update |
|---|---|---|
| `apphosting.yaml` (at root) | The actual config App Hosting reads for `vox-pop-core-api`. **Shadows** `apps/core-api/apphosting.yaml`. | Any time private's `apps/core-api/apphosting.yaml` changes its `env:` block (new secret binding, new env var) — mirror the change here. The synced file in `apps/core-api/apphosting.yaml` is documentation only. |
| `package.json` (workspaces) | Declares which workspace packages exist. | Globs (`apps/*`, `packages/*`) catch most additions automatically. Only edit if a new package lands at an unusual path. |
| `package.json` (`build` script) | Drives `npm run build` at deploy time. | When a new workspace package's `build` would slow down or break the core-api deploy (UI packages, type-only packages). Enumerate just what core-api needs. |
| `package-lock.json` | Pins the install tree for `npm ci`. | Every time a workspace package's `package.json` dependencies change in private — the sync will bring in the new package.json but the lockfile resolution has to be regenerated here (`npm install --package-lock-only`). |
| `tsconfig.json` | Root TS config for the public workspace. | When a new package's `paths`/`references` need to be visible from the public mirror's TS toolchain. |

All five drift in different ways. The discipline: after merging a private PR that touches workspace shapes or backend config, do a `diff` between private's equivalents and the public mirror's. The runbook's "Adding a new workspace package" subsection above is a checklist for the most common case.

## What's in the carve-out

As of 2026-05-24, the public mirror carries six subtree prefixes (in `SUBTREES` order in the sync workflow):

- `apps/core-api/` — Hono service. The deployable; this is what `vox-pop-core-api` App Hosting builds.
- `apps/embed/` — Vite + React iframe client (PR #450). Deploys to **Firebase Hosting**, not App Hosting. Its `build` is intentionally excluded from the core-api root build script.
- `packages/core/` — domain logic (Phase 4a port).
- `packages/shared/` — Zod schemas + types.
- `packages/design-tokens/` — CSS variables, TS constants, Tailwind preset (PR #448).
- `packages/embed-ui/` — composed React components shared between apps/web and apps/embed (PR #449).

Still planned, not yet shipped:

- **GitHub Pages docs site** — landing + API reference + embed how-to. Will land once apps/embed's hosting story is verified.

## Post-mortem: 2026-05-24 rollout outage

A five-blocker cascade kept private master's commits from reaching production for roughly 48 hours (2026-05-22 evening → 2026-05-24 mid-day). Documenting here so the patterns are recognized faster next time.

### Timeline

- **2026-05-19 (PR #423)**: `apps/core-api/apphosting.yaml` (private) gains a `SYSTEM_AUTH_TOKEN` secret binding. The secret was never created in Secret Manager. Latent — no caller exercised the binding yet, so the misconfig went unnoticed.
- **2026-05-22**:
  - PR #446 (stage 1 of PR-F3b) adds `SYSTEM_AUTH_TOKEN` to root `apphosting.yaml` (private — for the web backend). Web rollout begins failing on missing secret.
  - PRs #448, #449 add `packages/design-tokens` and `packages/embed-ui` with `"prepare": "tsc"` scripts. Sets up blocker #2 (latent).
  - PR #450 adds `apps/embed` to the SUBTREES list. Sync workflow starts failing because the public mirror doesn't have an `apps/embed` prefix yet for `git subtree merge` to merge into. All subsequent syncs fail at the `apps/embed` step, before pushing public main → core-api stops receiving updates without any signal on the private repo (workflow runs are red but easy to miss).
- **2026-05-23**: PR-F3b stages 2-5 land on private master. None of them deploy because:
  - Web rollouts blocked on blocker #1 (secret) + #2 (prune).
  - Core-api rollouts blocked because the sync workflow can't push public main (blocker #3).
- **2026-05-24**: Investigation begins. Five blockers fixed in this order:

### The five blockers

| # | Blocker | Surfaced | Root cause | Fix |
|---|---|---|---|---|
| 1 | `SYSTEM_AUTH_TOKEN` secret missing in Secret Manager | App Hosting "Misconfigured Secret" at preparer step | Binding referenced a secret that was never created | `firebase apphosting:secrets:set SYSTEM_AUTH_TOKEN` + grantaccess to both backends |
| 2 | `npm prune --production` retriggered workspace `prepare` scripts after dev deps removed | `tsc: not found` (code 127) during build step | npm's prune behavior with workspaces re-runs `prepare` hooks; `tsc` lives in devDependencies which prune just removed | Guard `prepare` with `command -v tsc` (commit 0e5f97d) |
| 3 | Sync workflow couldn't bootstrap new `apps/embed` prefix in public mirror | `fatal: 'apps/embed' does not exist; use 'git subtree add'` | `git subtree merge` requires the prefix to already exist; the workflow only used `merge`, not `add` | Workflow + script fall back to `git subtree add` for new prefixes (commit 2041da6). Plus one-time manual bootstrap. |
| 4 | Public mirror's `package-lock.json` out of sync with synced workspace packages | `npm ci EUSAGE: Missing N packages from lock file` | Public mirror's lockfile isn't auto-synced from private; new workspace packages weren't reflected | Regenerate in a local clone with `npm install --package-lock-only` + commit |
| 5 | Public mirror's root `apphosting.yaml` missing the `SYSTEM_AUTH_TOKEN` binding | Endpoints returned `503 "System auth not configured"` at runtime, even after code deployed | Root `apphosting.yaml` shadows the synced `apps/core-api/apphosting.yaml`; the shadowing file is public-mirror-only and not auto-synced | Add the binding to the shadowing file directly |

### Lessons / patterns to recognize

1. **"Latent until exercised" failures hide in the public mirror.** Blocker #1 sat for three days because no caller was hitting the new secret-gated endpoint. Blocker #5 sat undetected for five days for the same reason. Mitigation: add an end-to-end smoke probe to the post-deploy verification — at minimum, hit `/api/v1/system/rate-limit/check` with the system token after every core-api rollout to confirm system-auth resolves.

2. **`npm prune --production` and workspace `prepare` hooks don't mix.** Any workspace package that uses `prepare` to build dist artifacts will fail App Hosting's prune step unless the build tool survives the prune. The `command -v tsc` guard is the cheapest fix; the more thorough fix would be to move the build out of `prepare` entirely (consumers explicitly run `npm run build -w <package>` before they import). Worth revisiting if the guard pattern propagates.

3. **The public mirror has its own private files that need manual coordination.** The sync workflow only moves source files in the SUBTREES list; root-level config (`package.json`, `package-lock.json`, `apphosting.yaml`, `tsconfig.json`) is the operator's responsibility. The "Files at the public repo root" table above is the canonical list. When in doubt, diff against the equivalent file on private.

4. **Workflow failures are easy to miss.** The sync workflow ran red for five consecutive commits before anyone noticed. Mitigation wired: `.github/workflows/notify-sync-failures.yml` uses a `workflow_run` trigger to open (or comment on, if one is already open) a `sync-public-core-failure`-labeled GitHub issue whenever the sync workflow finishes in a failure state. If such an issue is open or accumulating comments, the sync is broken and needs hands-on attention before any new core-api or embed-affecting commit will reach production.

5. **First-time prefix additions are now safe.** The workflow + script fall back to `git subtree add` for prefixes that don't yet exist in the public mirror. Future SUBTREES list additions don't need a manual bootstrap step — just append the prefix to the SUBTREES env var and the `paths:` filter, and the first sync will bootstrap it. (Still requires the lockfile regeneration step from "Adding a new workspace package" above.)

### Follow-up: npm-audit findings from the lockfile regen (2026-05-24)

Regenerating the public mirror's `package-lock.json` (blocker #4 above) surfaced 18 vulnerable packages on the public chain (the `metadata.vulnerabilities.total` field from `npm audit --json` — counted per-package, not per-advisory; the 18 packages aggregate ~19 individual advisory records). Triaged and split into three PRs:

- [#466](https://github.com/bbthorson/vox-pop/pull/466) `hono ^4.6.0 → ^4.12.22` — closes 5 individual advisories on the `hono` package. None reachable in core-api's usage (no JSX, no `hono/jwt`, no `hono/cache`, no `bodyLimit()`); bump is hygiene + audit-noise.
- [#467](https://github.com/bbthorson/vox-pop/pull/467) lockfile-only transitive bumps via `npm update` — closes 11 advisories across 4 packages (`protobufjs`, `@protobufjs/utf8`, `fast-xml-parser` / `fast-xml-builder`, `@tootallnate/once`). No package.json change; the existing semver ranges already permit the patched versions, npm just doesn't bump within-range automatically.
- This commit — documents the two clusters we're **accepting**, below.

After both PRs merge and the public mirror's lockfile is regenerated, expected audit state on the public mirror: **18 → 13 vulnerable packages** (5 cleared: `hono`, `protobufjs`, `@protobufjs/utf8`, `fast-xml-builder`, `@tootallnate/once`). The remaining 13 cover the nested-uuid 8.x/9.x and esbuild-dev-server clusters documented below, plus their dependency-chain rollups (e.g. `firebase-admin` still appears because it transitively depends on storage which still has nested uuid).

### Accepted advisories on the public mirror

Two advisory clusters are intentionally **not** being fixed. Re-triaging on every lockfile regen is the wrong default — record once, re-evaluate only if the threat model changes or upstream releases a non-breaking fix path.

| Cluster | Pkgs / paths | Why accepted | Re-evaluate when |
|---|---|---|---|
| Nested `uuid` 8.x / 9.x | `@google-cloud/storage/node_modules/uuid` (8.3.2), `gaxios/node_modules/uuid` (9.0.1), `google-gax/node_modules/uuid` (9.0.1), `teeny-request/node_modules/uuid` (9.0.1) | Advisory ([GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq)) is "missing buffer bounds check in v3/v5/v6 when `buf` is provided". All callers in this chain use v4 (random). The "fix" `npm audit fix` proposes is `firebase-admin` downgrade to 10.3.0 — a semver-major regression in the wrong direction. The only forward path is upstream `@google-cloud/storage` / `gax` / `teeny-request` releasing versions that allow uuid `>=11.1.1`; `firebase-admin@13.x` currently pins these at `^7.19.0` / `^4.6.x` / `^9.0.0` respectively. | `firebase-admin@14.x` (or later) ships and raises the storage/gax/teeny-request peer pins. Check the `dependencies` block at `npm view firebase-admin@latest` and re-run the triage. |
| `esbuild <=0.24.2` (dev-server) | `vitest → vite → esbuild` | Advisory ([GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)) is "any website can send requests to and read responses from the local dev server". core-api uses esbuild as a *build* tool (no dev-server) and `vitest` for tests — neither path runs `vite dev`. The only fix path is `vitest@2 → 3`, which is a breaking change in the test API. Not worth the churn for an unreachable vector. | `vitest@3` is on the table for other reasons, OR core-api adopts something that actually exposes a dev server (unlikely). |

### Triage process for future lockfile regens

When the next public-mirror `npm install --package-lock-only` surfaces audit noise:

1. Run `npm audit --json > /tmp/audit.json` in the public-mirror clone, get the per-package list.
2. Cross-reference against the "Accepted" table above — those are pre-decided, skip them.
3. For everything else, ask: **is the vulnerable code path actually reachable in any deployed surface on the public mirror?** Most advisories assume attacker-controlled input that we never surface (proto descriptors, JSX, HTTP_PROXY env, dev-server endpoints). Grep `apps/` and `packages/` for the affected API surface — the public mirror carries `apps/core-api` (the main attack surface, all firebase-admin / hono / proto / xml deps live here), `apps/embed` (browser-side embed widget — minimal deps but check anyway), plus the `packages/{core,shared,design-tokens,embed-ui}` shared code. Most advisories will only matter for `apps/core-api`, but don't assume — grep first.
4. If reachable or genuinely uncertain → bump it, one PR per package, lockfile-only when possible.
5. If not reachable and not trivially fixable → add a row to the "Accepted advisories" table with the reasoning + a re-evaluate trigger. Better than re-debating it next time.
