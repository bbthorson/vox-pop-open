---
status: active
last_validated: 2026-09-09
---

# Deploying the BFF by hand

The fallback for when GitHub Actions cannot run and `merged` has stopped meaning
`shipped`. Everything here is a faithful translation of
[`.github/workflows/deploy-bff-worker.yml`](../.github/workflows/deploy-bff-worker.yml)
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

## The deploy

```bash
cd apps/vox-pop-api
npm run deploy:cf
```

That is the whole thing. It is `wrangler deploy` plus the two stamps:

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

`--var` **merges** with the `vars` block in `wrangler.jsonc` rather than
replacing it (verified by dry-run). That matters: clobbering
`AVATAR_PUBLIC_BASE_URL` would write a dead host into every avatar row the
service touched, and § 8.3's first trap is that such a row still validates.

## Verify

```bash
curl -fsS https://api.voxpop.audio/health
git rev-parse HEAD
```

The `sha` must match. Check the **canonical** origin, not
`vox-pop-api.bbthorson.workers.dev` — workers.dev would still answer if the
Custom Domain were misattached or its DNS record removed, which is the failure
that takes every client down at once.

## What this does NOT ship

**Secrets.** Eleven of them, set out-of-band with `wrangler secret put` and
unaffected by a deploy. `wrangler secret list --name vox-pop-api` shows the
names. See `wrangler.jsonc` for the list and where each value comes from.

**Bucket contents.** R2 objects are their own lifecycle.

**Not the schema, any more.** Migrations now run inside the deploy — see the
next section.

## Schema changes: the deploy applies them

`deploy-bff-worker.yml` has an `Apply pending schema migrations` step, between
the bundle assertions and the upload. So the ordinary case needs nothing from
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
gcloud secrets versions access latest --secret=DATABASE_URL --project=vox-pop-simple | gh secret set DATABASE_URL --repo bbthorson/vox-pop --env production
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
git revert <sha> && git push        # then let CI deploy, or run deploy:cf
```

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
