# Deploying the BFF (and telephony) by hand

The fallback for when GitHub Actions cannot run and `merged` has stopped meaning
`shipped`. Everything here is a faithful translation of
[`.github/workflows/deploy-bff.yml`](../.github/workflows/deploy-bff.yml) — if
the two ever disagree, the workflow is authoritative and this file is stale.

## Why this exists

The BFF deploy is automated precisely because it once wasn't: the service was
deployed by hand in July 2026 and then drifted four merged PRs behind master
before anyone noticed. `deploy-bff.yml` exists to make that impossible.

The gap this file fills is the one the workflow can't cover — **the workflow
itself not running.** GitHub Actions has been blocked account-wide twice now on
the Actions minutes quota, each time for several days:

- **August 2026 (first)** — recorded in `ci.yml`'s own header: the quota
  *"blocked BOTH Cloud Run deploy workflows for four days and shipped a login
  outage."*
- **2026-08-10 onward (second)** — every run on every branch failing in 3–12
  seconds with `runner_id: 0` and no logs, because no runner is ever assigned.

Both times the symptom was the same and is easy to misread: the repo looks
healthy, PRs merge, the frontends keep shipping (Cloudflare Workers Builds is a
separate system and is unaffected), and **only the Cloud Run services go quietly
stale.** Nothing surfaces that. This runbook is how you ship anyway.

## When to use it

Use it when Actions is blocked *and* something merged that the BFF serves.
Otherwise let the workflow do its job — an automated deploy from a clean checkout
is strictly safer than the manual path, for the reasons in
[§ Two footguns](#two-footguns-that-only-exist-on-the-manual-path).

The BFF is affected by changes under `apps/vox-pop-api/**`, `packages/**`,
`Dockerfile`, or the workflow itself — the same path filter the workflow uses.

## 0. Preflight — confirm it is actually stale

Do not deploy on the assumption that it's behind. Ask the service:

```bash
URL=$(gcloud run services describe vox-pop-api \
  --project vox-pop-simple --region us-east4 --format='value(status.url)')
curl -fsS "$URL/health"
```

`/health` reports `COMMIT_SHA` and `BUILD_TIME` because the deploy stamps them
— that is the entire reason they're stamped. Compare against:

```bash
git rev-parse origin/master
```

Match? Nothing to do. Different? Continue.

## 1. Deploy

```bash
git fetch origin master && git checkout master && git pull --ff-only origin master
git status --porcelain          # MUST be empty — see footgun 1
SHA=$(git rev-parse HEAD)

gcloud run deploy vox-pop-api \
  --source . \
  --project vox-pop-simple \
  --region us-east4 \
  --service-account firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com \
  --allow-unauthenticated \
  --min-instances=1 \
  --update-env-vars "COMMIT_SHA=${SHA},BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --quiet
```

`--source .` builds the root [`Dockerfile`](../Dockerfile) through Cloud Build.
The build context is the repo **root** on purpose: npm workspaces keep one
`package-lock.json` there, and esbuild bundles `@vox-pop/hosted` +
`@vox-pop/shared` from *source* via tsconfig path aliases, so the whole
workspace has to be present.

`--min-instances=1` is set here rather than left on the service because it was
invisible there — nothing in the repo recorded the scaling posture, so nothing
revealed that every resumed session paid a cold start. Its counterpart is
`minInstances` in `apphosting.yaml`; keep the two in step.

## 2. Verify — this is the point, not a formality

```bash
sleep 10
URL=$(gcloud run services describe vox-pop-api \
  --project vox-pop-simple --region us-east4 --format='value(status.url)')
curl -fsS "$URL/health" | tee /dev/stderr | grep -q "$SHA" \
  || echo "FAIL: /health does not report $SHA"
```

Quoting the workflow: *"A green deploy that shipped the wrong code is the failure
mode this whole workflow exists to prevent — so assert it, loudly."* On the
manual path that risk is **higher**, not lower, because of footgun 1.

## 3. Rollback

Cloud Run keeps revisions, so recovery is a traffic switch rather than a rebuild:

```bash
gcloud run revisions list --service vox-pop-api \
  --project vox-pop-simple --region us-east4 --limit 5

gcloud run services update-traffic vox-pop-api \
  --project vox-pop-simple --region us-east4 \
  --to-revisions=<previous-revision>=100
```

Know the previous revision name *before* you deploy, so a rollback is one command
and not a research task.

## Two footguns that only exist on the manual path

### 1. `--source .` uploads your working directory, not a git ref

CI does a fresh checkout; you do not. Uncommitted edits and untracked-but-not-
ignored files ship straight to production. That is why step 1 checks
`git status --porcelain` before building.

There is **no `.gcloudignore`** in this repo, so `gcloud` falls back to
`.gitignore` as the upload filter. That works — the Dockerfile runs its own
`npm ci`, and the bundle is built from source — but it means the exclusion set is
one nobody maintains with *uploads* in mind. Notably `.gitignore` excludes
`/scripts/*` behind an allow-list, which is harmless for the image (the BFF build
does not read `scripts/`) but is the sort of coupling worth knowing about before
you debug a surprising build context.

### 2. `--update-env-vars`, never `--set-env-vars`

This is the one that causes an outage.

Every real secret and config value the service needs —
`ANTIPHONY_SERVICE_TOKEN`, `SYSTEM_AUTH_TOKEN`, `SESSION_JWT_PRIVATE_KEY`,
`ADMIN_SERVICE_ACCOUNT_JSON`, `ANTIPHONY_API_BASE_URL`, `ALLOWED_ORIGINS`,
`FIREBASE_PROJECT_ID`, the Twilio trio — is configured **on the service** and is
deliberately not repeated in the workflow, because `gcloud run deploy` preserves
existing config for any flag it isn't given.

| Flag | Behaviour |
| :--- | :--- |
| `--update-env-vars` | **Merges.** Sets the named vars, leaves every other one alone. |
| `--set-env-vars` | **Replaces the entire set.** Everything not named is deleted. |

`SESSION_JWT_PRIVATE_KEY` is required for the service to start at all
(`assertProductionKeyConfigured`), so a `--set-env-vars` slip fails the startup
probe rather than coming up silently signing with an ephemeral key. Recoverable
via rollback — but self-inflicted, and avoidable by never typing that flag.

## Optional: close out `AUDIO_RENDITION_FUNCTION_URL`

A manual deploy is the natural moment to land the one outstanding BFF env var,
tracked in [`tech-debt.md`](tech-debt.md). It points at the deployed
`audioRendition` Cloud Function and switches reply downloads from raw webm to
named mp3.

Setting an env var does **not** require a rebuild. If the service already runs
the code you want, `services update` is the whole job:

```bash
gcloud run services update vox-pop-api \
  --project vox-pop-simple --region us-east4 \
  --update-env-vars "AUDIO_RENDITION_FUNCTION_URL=<url>"
```

If you *are* rebuilding, fold it into step 1's deploy instead — this replaces
that block's `--update-env-vars` line, it is not a command on its own:

```bash
gcloud run deploy vox-pop-api \
  --source . \
  --project vox-pop-simple \
  --region us-east4 \
  --service-account firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com \
  --allow-unauthenticated \
  --min-instances=1 \
  --update-env-vars "COMMIT_SHA=${SHA},BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ),AUDIO_RENDITION_FUNCTION_URL=<url>" \
  --quiet
```

**Confirm the function is actually deployed first.** `functions/` has never had a
deploy workflow — it ships via a manual `npm run deploy` from that directory — so
its deployed state is not implied by anything in master. Unset is a supported
state (downloads fall back to the stored blob); a *wrong* URL is not fatal either
(the BFF `HEAD`-probes and falls back) but buys nothing and adds a 20s probe
timeout to the first download. See [`local-dev.md`](local-dev.md) § Optional BFF
vars.

Two copy strings still describe downloads as WebM/MP4 and become wrong the moment
this var is set — `tech-debt.md` names them. Fix them in the same change.

## The sibling: telephony — NOT Cloud Run any more

`apps/telephony` **no longer deploys to Cloud Run.** The service, its workflow
(`deploy-telephony.yml`) and `Dockerfile.telephony` were all deleted 2026-08-19,
once Twilio's last number was repointed onto `telephony.voxpop.audio`.

Nothing on this page applies to it. It is a Cloudflare Worker, deployed by
[`.github/workflows/deploy-telephony-worker.yml`](../.github/workflows/deploy-telephony-worker.yml),
and by hand with:

```bash
npx wrangler deploy -c apps/telephony/wrangler.jsonc
```

Two things that page's Cloud Run instincts get wrong here:

- **Config is committed, not set on the service.** `TELEPHONY_PUBLIC_BASE_URL`
  and friends live in `apps/telephony/wrangler.jsonc`, so changing one is a
  commit plus a deploy — there is no `gcloud run services update` equivalent and
  no one-command undo. Secrets are the exception (`wrangler secret put`).
- **There is no rollback deployable.** Cloud Run was the standby until it was
  deleted; now the only rollback is deploying an older commit. `src/index.ts`
  survives as the **local dev** entry (`npm run dev`), not as a shippable one.

Note `packages/**` still triggers both the BFF and telephony, so a shared-package
change that goes unshipped leaves both stale.

## Keeping this file honest

If you change `deploy-bff.yml`, change this too. A runbook that has drifted from
the workflow is worse than no runbook — it will be trusted exactly once, in the
situation where nothing else is working.
