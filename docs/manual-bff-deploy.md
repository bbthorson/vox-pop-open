---
status: active
last_validated: 2026-12-23
---

# Deploying the BFF by hand

The fallback for when GitHub Actions cannot run and `merged` has stopped meaning
`shipped`. Everything here is a faithful translation of the `deploy_bff` job in
[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)
— if the two ever disagree, the workflow is authoritative and this file is stale.

> **Rewritten 2026-08-20.** This document described a `gcloud run deploy --source`
> against a root `Dockerfile`. The BFF is a **Cloudflare Worker** now; the Cloud
> Run service, the Dockerfile, `deploy-bff.yml` and the esbuild bundle are all
> deleted. The telephony half of this runbook went the same way on 2026-08-19
> and lives in `apps/telephony/README.md`.

## Why this exists

The BFF deploy is automated precisely because it once wasn't: the service was
deployed by hand in July 2026 and then drifted four merged PRs behind master
before anyone noticed. The gap this file fills is the one a workflow cannot
cover — **the workflow itself not running.** GitHub Actions has been blocked
account-wide twice on the Actions minutes quota, each time for several days.
That was while this repo was private and its minutes were billed; it has been
public since 2026-12-23, where standard runners are free. What is left to plan
for is an outage of Actions itself.

### What you can ship while Actions is down

`master` only takes merges through a PR whose four required CI checks have
passed, and those checks run on Actions. So while Actions is down **nothing new
reaches `master`**, and a hand deploy ships a commit that is already there: one
that merged before the outage, or whose CI passed and whose deploy job then
never ran. Never hand-deploy a branch. That is how production drifts from
`master` without anyone noticing, which is the failure this file exists to
prevent.

## The deploy

A hand deploy follows `deploy_bff`: build, check the bundle, migrate, upload,
then verify (§ Verify). The migration step is the one people skip: when the workflow does not run, its
migration step does not run either.

```bash
git checkout master && git pull --ff-only
npm ci
cd apps/vox-pop-api

# 1. Build the bundle exactly as wrangler will upload it
npm run build:cf

# 2. The workflow's two bundle assertions. Stop if either fails
grep -q firebase-admin .wrangler-dist/worker.js && echo "STOP: firebase-admin is bundled"
gzip -c .wrangler-dist/worker.js | wc -c   # must be under 1,536,000 bytes (1500 KiB)

# 3. Schema first. Read the pending list before applying it
npm run migrate:prod -- --dry-run
npm run migrate:prod

# 4. Upload, with the two stamps
npm run deploy:cf
```

The order is the workflow's, and the reason is in § Schema changes: prove the
artifact, then migrate, then ship. `migrate:prod` reads `DATABASE_URL` from
Secret Manager, so it needs a `gcloud` login on `vox-pop-simple`. If the
dry-run lists a drop, a rename or a backfill pair, stop and read § Two cases
the deploy still cannot do for you first.

`deploy:cf` is `wrangler deploy` plus the two stamps:

```
wrangler deploy \
  --var COMMIT_SHA:$(git rev-parse HEAD) \
  --var BUILD_TIME:$(date -u +%Y-%m-%dT%H:%M:%SZ)
```

**Never run a bare `wrangler deploy`.** It ships a Worker whose `/health`
reports `sha: "dev"`, which is indistinguishable from a deploy that silently
shipped the wrong code — and is exactly what telephony's live Worker reported for
weeks while its README said to use `deploy:cf`. A convention is not a control,
which is why CI asserts the sha rather than trusting the instruction.

`--var` **merges** with the `vars` block in `apps/vox-pop-api/wrangler.jsonc`
rather than replacing it (verified by dry-run). That matters: clobbering
`AVATAR_PUBLIC_BASE_URL` would write a dead host into every avatar row the
service touched, and such a row still validates. That is the first trap in
`specs/future/cloudflare-migration.md` § 8.3.

## Verify

```bash
curl -fsS https://api.voxpop.audio/health
git rev-parse HEAD
```

The `sha` must match `HEAD`, and `deployedAt` must match the `BUILD_TIME` that
`deploy:cf` just stamped. That is what the workflow's
`.github/actions/assert-deployed-version` checks. A matching `sha` alone can be
an *earlier* deploy of the same commit, which is exactly what you see when
this run's upload did not take. Give it up to two minutes, because route
propagation lags the upload. Check the **canonical** origin, not
`vox-pop-api.bbthorson.workers.dev` — workers.dev would still answer if the
Custom Domain were misattached or its DNS record removed, which is the failure
that takes every client down at once.

The workflow then checks that sign-in codes can be sent. By hand, read the same
`/health` response and confirm it contains `"twilioVerify":{"configured":true}`.
The workflow also posts an unassigned `+1555000xxxx` number to `/api/v1/auth/otp/send` and
expects a 400 `SMS_INVALID_NUMBER`, which proves the Twilio secrets work without
sending a text.

## What this does NOT ship

**Secrets.** Two are optional: `EXPO_ACCESS_TOKEN` and
`ATPROTO_GROUP_OAUTH_PRIVATE_KEYS`. `APP_DID_SIGNING_KEY` used to be, and is
**required** now: without it every call to Antiphony is refused with a 503.
They are set out-of-band with `wrangler secret put` and a
deploy does not touch them. `wrangler secret list --name vox-pop-api` shows the
names. The comment block at the end of `apps/vox-pop-api/wrangler.jsonc` has
the list and where each value comes from.

**Bucket contents.** R2 objects are their own lifecycle.

**Not the schema, when the workflow runs it.** The workflow applies migrations
as part of the deploy (next section). `deploy:cf` does not. On the hand path,
migrations are step 3 above.

## Schema changes: the deploy applies them

`deploy.yml` has an `Apply pending schema migrations` step in `deploy_bff`,
between the bundle assertions and the upload. So the ordinary case needs nothing from
you: merge, and the migration is applied and then the code that needs it ships,
in that order, or neither does.

It sits after the bundle build on purpose. Migrating first and then failing the
size ceiling would leave the schema ahead of the code with nothing deployed —
the same split in the other direction. Prove the artifact, then migrate, then
ship. If the migration fails, the deploy stops and production keeps running the
previous version against the schema it already had.

`apps/vox-pop-api/scripts/migrate.ts` is safe to run unattended: each file applies in its own
transaction with its `schema_migrations` row written inside that same
transaction, so a file either applied and is recorded or neither. It also
refuses to run if an already-applied file's checksum has changed.

### ⚠️ Two cases the deploy still cannot do for you

**A migration that DROPS or RENAMES must not ride with its own code.** The
deploy applies migrations *before* it uploads, which is the correct order for an
additive change — a column the running Worker does not select is a column it
cannot notice — and the *wrong* order for a destructive one. Between the
migration and the upload, the still-running previous version reads the old
shape, which is now gone. That window is short but it is a real outage, and the
step cannot detect the difference because nothing in the SQL says which kind it
is.

So for a drop or rename, split it across two merges:

1. Merge the code that stops reading the old shape. It deploys; no migration is
   pending, so nothing changes in the database.
2. Merge the migration on its own. It applies against code that no longer cares.

**A migration that needs a BACKFILL between files is still applied by hand.**
`0004` creates the identity tables, a backfill populates them, and `0005` adds
the foreign keys that depend on that data. An unattended pass would try `0005`
before the backfill and fail. That failure is *safe* — the deploy stops and
nothing ships against a schema that did not take — but it is a red deploy
someone has to interpret, so do it deliberately instead:

```bash
npm run migrate:prod -w @vox-pop/api -- --dry-run    # what is pending
npm run migrate:prod -w @vox-pop/api -- --until 0004 # stop before the constraint
# run the backfill, then merge; the deploy picks up 0005
```

### Where the connection string lives

Two places, and rotating Neon means updating **both**:

- **Secret Manager** (`vox-pop-simple/DATABASE_URL`) — what `migrate:prod`
  reads, for the hand-run cases above.
- **The `production` environment secret** on the repo — what the deploy step
  reads.

The duplication is unavoidable: nothing local can read a GitHub secret, and
nothing on workerd can read Secret Manager. Provision the second from the first
without the value passing through a terminal:

```bash
gcloud secrets versions access latest --secret=DATABASE_URL --project=vox-pop-simple | gh secret set DATABASE_URL --repo bbthorson/vox-pop-open --env production
```

### The incident this is written from

*(Fixed by the deploy step above — kept because the blast-radius reasoning is
the part worth remembering, and because the second lesson still applies to the
hand-run cases.)*

PR #935 (prompt reach, 2026-09-06) added two nullable columns to
`prompt_app_state` and, in the same change, added them to the `SELECT` in
`getPromptAppStates`. The BFF auto-deployed on merge at 13:09 UTC; the migration
was applied by hand some minutes later. In between, every composed prompt read
was hitting columns that did not exist.

Two things worth taking from it:

**The blast radius was not the new feature.** The obvious reading was "the new
`POST /api/v1/reach` route will not work". But the columns went into the SELECT
that backs *every* prompt read — the dashboard list, prompt detail, org prompts,
and the public `/@handle/:promptId` pages. A missing column is not a degraded
feature; it is a failed query, everywhere that query runs.

**Ask what else is pending.** That run applied `0007` as well as `0008`.
`0007_telephony_routing_uniqueness.sql` is a security fix — launch audit blocker
5, one phone number to one account — and it shipped in #931 on 2026-09-05
alongside the code half that closes the same hole (`SYSTEM_OWNED_SETTINGS`). The
code went live on merge; the unique indexes sat unapplied until an unrelated
migration run picked them up the next day. A day, not a disaster, and it applied
cleanly (a duplicate would have failed the index, so there was no hijack to find)
— but nobody chose that gap, and nobody would have noticed it. Run `--dry-run`
first and read what comes back: the ledger knows what production is missing, and
memory does not.

## Rollback

There are no revisions to roll back to and no second origin. Rollback is
**another commit and another deploy**:

```bash
git switch -c revert-<sha> origin/master
git revert <sha>
git push -u origin revert-<sha>     # open a PR; merging it deploys
```

`master` refuses direct pushes, so the revert goes through a PR like any other
change. While Actions is down, that PR cannot merge (see § What you can ship
while Actions is down), and `wrangler rollback` below is the only lever left.

That is worse than Cloud Run's story, and it is the accepted price of Phase D
(`specs/future/cloudflare-migration.md` § 12). Budget for it before touching a
live path.

Cloudflare does keep prior versions, and a rollback *is* possible through
`wrangler rollback` — but it reverts the script only, not `wrangler.jsonc`'s
vars, so a deploy whose damage was a changed var is not fixed by it. Treat it as
a fast stopgap, never as the fix.

## Related

- [`apps/telephony/README.md`](../apps/telephony/README.md) — the same shape, for
  the service that made this move first.
- [`specs/future/cloudflare-migration.md`](../specs/future/cloudflare-migration.md)
  § 13 — which deploy systems retire when, and what is left on Google.
