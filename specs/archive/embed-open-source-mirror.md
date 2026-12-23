---
status: draft
last_validated: 2026-10-18
---

# Open-sourcing the embed widget as a one-way mirror

> **Archived 2026-12-23.** Superseded when the whole monorepo went public as
> `bbthorson/vox-pop-open`. The sync workflow and the mirror tooling were
> deleted, and `bbthorson/vox-pop-embed` is retired. Paths below describe the
> tree as it was.

> **Status:** done, 2026-10-18. `bbthorson/vox-pop-embed` is public and MIT
> (§ 8 decided: option (a)). The first sync was run by hand and reviewed;
> `.github/workflows/sync-embed-mirror.yml` now runs on every push to `master`
> that touches a published path. Tooling: `scripts/build-embed-mirror.mjs` and
> `scripts/embed-mirror/template/`.
> **Supersedes** the publishing half of
> [`embed-widget-carve-out.md`](embed-widget-carve-out.md), which assumed a
> `vox-pop-core` auto-sync that was never built (see
> [`../plan-d-repo-split.md`](../plan-d-repo-split.md)).
> **Prerequisite, met:** the embed's three calls are in the public API contract
> (`apps/vox-pop-api/openapi.public.json` 0.1.1, #1072). The test
> `apps/vox-pop-api/src/embed-public-surface.test.ts` keeps it that way.

## 1. Decision

The embed is published as **`bbthorson/vox-pop-embed`**, a public repo that is a
**one-way mirror** of three directories in this monorepo. This monorepo stays the
source of truth.

- **Why a mirror and not a move.** GitHub visibility is per repo.
  `packages/brand-ui` and `packages/design-tokens` are also used by `apps/web`
  and `apps/public`. Moving them out would turn an internal workspace edit into a
  cross-repo release.
- **Deploys don't change.** `embed.voxpop.audio` keeps deploying from this
  monorepo through Workers Builds and the `deploy_embed` job in
  `.github/workflows/deploy.yml`. The mirror deploys nothing.
- **Changes flow one way.** Issues are welcome on the mirror. A pull request is
  re-applied here by hand, credited with `Co-authored-by:`, and arrives back in
  the mirror on the next sync. The mirror's `CONTRIBUTING.md` says so.

## 2. What is published

| Mirror path | Source | Notes |
| --- | --- | --- |
| `apps/embed/` | `apps/embed/` | Includes the hand-written `apps/embed/public/widget.js`. Not `.env.production` (§ 6). |
| `packages/brand-ui/` | `packages/brand-ui/` | Depends on Antiphony's open `@antiphony/capture-kit` from npm. |
| `packages/design-tokens/` | `packages/design-tokens/` | No runtime deps. |
| `packages/shared/types/audio-limits.ts` | the same file, alone | Vendored so the embed's `shared/*` alias resolves unchanged (§ 3). |
| `eslint-config/`, `eslint-rules/`, `vitest-config/`, `tsconfig/` | the same root dirs | Copied as they are, so no relative import needs rewriting (§ 3). |
| root files | `scripts/embed-mirror/template/` | Root `package.json`, `.nvmrc`, `README.md`, `LICENSE`, `TRADEMARKS.md`, `CONTRIBUTING.md`, CI. |

Everything else stays private, including `specs/`, `docs/`, the BFF and
`apps/web`.

## 3. Dependencies on things outside the three directories

A survey found these. Each one has a fix.

| Dependency | Where | Plan |
| --- | --- | --- |
| `shared/types/audio-limits` (`REPLY_MAX_DURATION_MS`) | `apps/embed/src/App.tsx`, through the `shared/*` alias in `apps/embed/tsconfig.json` and `apps/embed/vite.config.ts` | Vendor the one file at its own path. The alias and the import stay as they are. The file has no imports. Its doc comment names internal services (Twilio, Clef, transcription billing): it holds nothing secret, but review it before the first sync. It stays in `@vox-pop/shared`, because telephony and mobile use it. |
| `@vox-pop/shared` listed as a dependency | `apps/embed/package.json` | Remove it from the monorepo's `apps/embed/package.json`, then `npm install` and commit the lockfile. Nothing imports the package: the one real link is the path alias. The CI comment in `.github/workflows/ci.yml` already says the embed's build subset leaves it out. |
| Root ESLint config and custom rules | `apps/embed/eslint.config.js`, `packages/brand-ui/eslint.config.mjs`, `packages/design-tokens/eslint.config.mjs` → `eslint-config/base.mjs`, `eslint-rules/index.mjs` | Copy both directories. `eslint-rules/` includes the Firebase guard rules, which are harmless but noisy. Use a trimmed `eslint-rules/index.mjs` only if that bothers anyone. |
| Vitest presets | `apps/embed/vitest.config.ts`, `packages/brand-ui/vitest.config.ts` → `vitest-config/` | Copy the directory. `vitest-config/aliases.ts` maps packages the mirror doesn't have. An alias to a missing path is inert unless something imports it. |
| `tsconfig/react-library.json` | `packages/brand-ui/tsconfig.json` | Copy `tsconfig/`. |
| `specs/design-system.md` | `packages/design-tokens/spec-header.test.mjs` | Don't publish the spec. In the monorepo, split the design-tokens `test` script: `test` runs `tokens.lockstep.test.mjs`, and a new `test:spec` runs `spec-header.test.mjs` from the root `test`. The mirror runs `test` only. |
| Root script `build:packages:embed` | `apps/embed/package.json` `build:cf` | The mirror's root `package.json` defines a script with the same name. |
| Root pins and overrides (`vite`, `esbuild`, `@vitejs/plugin-react`, `wrangler`) | root `package.json` | Copy the ones the embed needs into the template's root `package.json`. The sync job checks them against the monorepo's and fails on a mismatch. |

`brand-ui` does not import `@vox-pop/shared`. The mentions of it are comments only.

## 4. The sync workflow (in this monorepo)

**Files:**
- `.github/workflows/sync-embed-mirror.yml`;
- `scripts/build-embed-mirror.mjs`;
- `scripts/embed-mirror/template/`.

**Trigger:**
- `push` to `master`, path-filtered to the sources in § 2 plus the template and
  the script;
- `workflow_dispatch`.

This workflow is not a required check, so a `paths:` filter is safe here. That
is unlike `ci.yml`, as CLAUDE.md § How work lands on master explains.

**Steps:**
1. Check out the monorepo at the pushed SHA.
2. Run `node scripts/build-embed-mirror.mjs out/`. The script:
   - copies from an **allowlist** (§ 2), never a denylist;
   - skips `node_modules`, `dist`, `.env*` except `.env.example`, and
     `*.local`;
   - overlays the template;
   - writes `out/SOURCE` with the monorepo SHA.
3. **Leak guard**, which fails the job:
   - a file outside the allowlist;
   - any `.env*` other than `.env.example`;
   - a match from a small pattern list: `account_id`, `CLOUDFLARE_`,
     `-----BEGIN`, `sk_live`, `AIza`;
   - a `gitleaks` scan of `out/`.
4. **Standalone lockfile:** run `npm install --package-lock-only
   --ignore-scripts` in `out/`. The monorepo lockfile can't be pruned to three
   workspaces with stock npm, so the mirror resolves its own lockfile. The
   overrides in § 3 keep it close to the monorepo's versions.
5. **Prove it builds before pushing:** in `out/`, run `npm ci`, then
   `npm run build:packages:embed`, `npm run typecheck`, `npm run lint`,
   `npm test` and `npm run build -w @vox-pop/embed`. A mirror that can't build
   never reaches GitHub.
6. **Push:**
   - clone the mirror's `main`;
   - replace its tree with `out/`, keeping the mirror's own `.git`;
   - commit `Sync from bbthorson/vox-pop@<sha>` and push.

   Commits are appended, never force-pushed, so forks and links keep working.
   The history is **fresh**: only sync commits, never monorepo history. A
   commit message doesn't name the private PR, because its title could leak
   private work.

**Credentials:** an SSH **deploy key** with write access to `vox-pop-embed` only,
stored in this repo as the secret `EMBED_MIRROR_DEPLOY_KEY`. It is preferred
over a PAT because its blast radius is one repo.

**First run:** `workflow_dispatch` only. The `push` trigger is enabled after the
first published tree has been reviewed (§ 9).

## 5. The mirror's own CI

`.github/workflows/ci.yml` in the mirror, from the template:
- on push and pull request;
- Node from `.nvmrc` (22);
- `npm ci`, then `build:packages:embed`, `typecheck`, `lint`, `test` and the
  embed `build`.

It deploys nothing and needs no secrets.

Mirror repo settings, which each need approval when they're applied:
- issues on, wiki off;
- auto-delete head branches on;
- Dependabot alerts on, with **no** Dependabot version PRs, because bumps land
  in the monorepo;
- branch protection on `main` so that only the deploy key pushes.

## 6. Account-specific config: what the check found

Checked across the three directories: no secrets, account IDs, KV/R2 IDs or
analytics IDs.

- **Account IDs:** `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` live only
  in GitHub secrets, used by `.github/workflows/deploy.yml`.
- **`apps/embed/wrangler.jsonc`:** worker name `vox-pop-embed`, an assets-only
  worker with no account ID, routes, domains, bindings or vars. Publish it
  as it is.
- **`apps/embed/.env.production`:** committed, with `api.voxpop.audio` and
  `voxpop.audio`. These are public URLs, not secrets, but they are this
  deployment's config. **Leave it out of the mirror.** Keep `.env.example` with
  its localhost values, and document both variables in the README.
- **Hostnames in comments and copy:** fix these in the monorepo before the
  first sync, because they're stale anyway:
  - `apps/embed/README.md`: Workers Builds dashboard settings, and the
    `ALLOWED_ORIGINS` "set on the Cloud Run service", which is stale. Rewrite
    it for a public reader: what it is, how to run it, the env vars and the
    API contract it calls.
  - `apps/embed/src/App.tsx`: an `embed.voxpop.com` example.
  - `apps/embed/public/widget.js`: comments describing apps/public's
    middleware and `frame-ancestors`.
  - `packages/brand-ui/src/components/ReplyDot.tsx`: says the embed passes
    `https://inbox.voxpop.audio`, but `.env.production` sets
    `https://voxpop.audio`. There are also `voxpop.com` examples.
  - `packages/brand-ui/src/components/EmbedPrompt.tsx`: an `embed.voxpop…`
    example.
  - `apps/embed/src/lib/config.ts`: a comment about the retired core-api.
- **Fonts:** `@fontsource/rubik` and `@fontsource/arvo` come from npm under
  OFL-1.1, and no font files are committed. The README credits them.
- **Brand mark:** there are no image files. The logo is code
  (`packages/brand-ui/src/components/DotMark.tsx`), so the trademark note has
  to cover it explicitly (§ 7).

## 7. README, licence, trademark

- **`LICENSE`:** MIT, "Copyright (c) 2025-2026 Brad Thorson", the same text as
  the root `LICENSE`. **Blocked on § 8.**
- **`TRADEMARKS.md`:**
  - MIT covers the code, not the marks. "Vox Pop", the dot mark rendered by
    `DotMark` and the voxpop.audio domain are Brad Thorson's trademarks.
  - Forks and redeployments must use their own name and mark, and must not
    imply endorsement.
  - Saying a fork is "compatible with the Vox Pop API", or "based on
    vox-pop-embed", is fine.
- **`README.md`:**
  - what the widget is, with the `<script src=…/widget.js>` and
    `<vox-pop-prompt handle=… prompt-id=…>` snippet;
  - the three API calls, linking the public reference on the /developers page,
    which is Preview;
  - local dev against `localhost:8091`, with the variables from
    `.env.example`;
  - how to deploy your own copy (`wrangler deploy`, assets only);
  - the one-way mirror rule and `SOURCE`;
  - font credits and the licence and trademark notes.
- **`CONTRIBUTING.md`:** issues welcome. PRs are reviewed, then landed upstream
  and synced back.

## 8. Licence posture (decided 2026-10-18: option (a))

The monorepo's README says MIT, and the root `LICENSE` is MIT. But
`docs/features.yaml` and `specs/data-separation.md` § 1 call the hosted tier
"commercial". These fit together only if "commercial" means *hosted and not
published*, not *under a different licence*.

Before the mirror goes public, Brad needs to confirm one of these:
- **(a)** the whole monorepo is MIT and "commercial" only means "we run it";
- **(b)** the mirror is MIT, and the private monorepo gets a proprietary or
  unlicensed notice, with the README badge fixed to match.

Either way the mirror can be MIT. What must not happen is a public mirror whose
licence contradicts the repo it says is its source.

**Decided: (a).** Everything stays MIT. "Commercial" in the tier tables means
Vox Pop runs the hosted tier, not that its code is under another licence.

## 9. Order of work

All six steps are done (2026-10-18): prep in #1081, the repo created and the
deploy key added by Brad, the first sync reviewed, the `push` trigger and links
in the follow-up PR, and the two older docs updated.

1. **Monorepo prep PR** (safe, no outward effect):
   - remove the unused `@vox-pop/shared` dependency and commit the lockfile;
   - split the design-tokens `test` script;
   - scrub the comments in § 6 and rewrite `apps/embed/README.md`;
   - add `scripts/build-embed-mirror.mjs`, the template and the workflow, with
     `workflow_dispatch` only;
   - run the script locally and attach the file list to the PR.
2. **Brad decides the licence (§ 8)** and approves creating the repo.
3. **Brad, or Claude with approval,** creates the empty public
   `bbthorson/vox-pop-embed`, adds the deploy key and sets the repo settings
   (§ 5).
4. **First sync** by `workflow_dispatch`, then a review of the published tree.
5. **Enable the `push` trigger.** Link the mirror from the vox-pop README,
   `docs/api-versioning.md` and the /developers page.
6. **Update [`embed-widget-carve-out.md`](embed-widget-carve-out.md)** to point
   here, and fix [`../plan-d-repo-split.md`](../plan-d-repo-split.md), which
   still describes a `vox-pop-core` mirror that doesn't exist.

## 10. Risks

- **Lockfile drift.** The mirror resolves its own versions. Step 5 of § 4
  catches a broken build. A subtle runtime difference wouldn't be caught, but
  the deployed widget is built from the monorepo, not the mirror.
- **Accidental leaks through new files.** The allowlist plus the leak guard
  means a new file has to be named deliberately before it publishes.
- **Contract drift.** If the embed starts calling a non-public route,
  `embed-public-surface.test.ts` fails here before any sync.
