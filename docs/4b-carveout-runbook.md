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

## Future: keeping the public repo in sync

When you change `apps/core-api/`, `packages/core/`, or `packages/shared/` in the private repo, push those commits to the public repo:

```bash
cd ~/Code/personal/vox-pop-simple
git subtree push --prefix=apps/core-api git@github.com:bbthorson/vox-pop-core.git apps-core-api-sync
git subtree push --prefix=packages/core   git@github.com:bbthorson/vox-pop-core.git pkg-core-sync
git subtree push --prefix=packages/shared git@github.com:bbthorson/vox-pop-core.git pkg-shared-sync
```

Then in the public repo, merge each `*-sync` branch into `main` (or open them as PRs first, your call).

`git subtree push` is fairly heavy — it re-walks history every time. For frequent updates, switch to a `git filter-repo` based mirror script. Not needed yet at solo-developer cadence.

## What's NOT in the carve-out (yet)

These are planned for later 4b PRs, not the initial split:

- **`apps/embed/`** — Vite + React iframe client carved out of `apps/web/src/components/public/*`. Needs the carve-out work in apps/web first.
- **`packages/embed-ui/`** — Shared UI library backing both `apps/embed/` (open) and `apps/web` (closed).
- **GitHub Pages docs site** — landing + API reference + embed how-to. Lands once `apps/embed/` is on the public repo.

These all flow through the same `git subtree split` mechanism once they exist.
