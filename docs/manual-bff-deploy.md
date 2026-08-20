---
status: active
last_validated: 2026-08-20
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
lifecycles — `npm run migrate:prod -w @vox-pop/api` for the latter.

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
