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

**Bucket contents and schema.** R2 objects and the Neon schema are their own
lifecycles — `npm run migrate:prod -w @vox-pop/api` for the latter. Which
lifecycle runs *first* is not a detail; see the next section.

## Schema changes: migrate before you merge

**The deploy is automatic and the migration is not.** `deploy-bff-worker.yml`
fires on every push to master touching `apps/vox-pop-api/**` or `packages/**`,
so code reaches production within minutes of a merge. `migrate:prod` is an
operator action someone has to remember. Nothing enforces an order between them,
which means the default order is the wrong one.

So, for a change where new code reads new schema:

```bash
npm run migrate:prod -w @vox-pop/api -- --dry-run   # what is pending
npm run migrate:prod -w @vox-pop/api               # apply it
# only then merge the PR
```

An **additive** migration is safe to apply ahead of its code: a column the
running Worker does not select is a column it cannot notice. That asymmetry is
what makes migrate-first the correct default rather than a trade-off.

A migration that **drops or renames** is the mirror image — the running code
still reads the old shape, so it deploys first and the migration follows. There
is no single rule that covers both; decide which direction your change is before
you merge it.

### The incident this is written from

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
