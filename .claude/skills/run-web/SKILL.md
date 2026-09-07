---
name: run-web
description: Launch the Vox Pop web dashboard locally (BFF + web + public + seeded PGlite database) and drive it in a browser. Use when asked to run, start, screenshot, or manually verify the app — anything that needs the dashboard actually rendering with data. The dashboard is a pure HTTP client of the BFF, so a single server is never enough; this skill brings up the whole wired stack and authenticates via dev-login. The built-in /run and /verify skills should defer to this.
---

# Run the Vox Pop web app locally

The dashboard (`apps/web`) renders nothing useful without the full stack behind
it: the BFF (`apps/vox-pop-api`, on :8091) plus a seeded database. One command
brings it all up.

> **No emulators, no JDK, no cloud account.** `dev:stack` runs an in-process
> **PGlite** Postgres (`DATABASE_URL=pglite://./.pglite/dev`). The Firebase
> emulators are gone along with Firestore — `scripts/preflight.mjs` says it
> plainly: "every contributor now needs Node and nothing else." Export your own
> `DATABASE_URL` to run against a Neon branch instead.

> ℹ️ **Prompt/reply data comes from a local stub, not real Antiphony.**
> Post-Stream-4 E2 the canonical prompt/reply store is the standalone
> **Antiphony** service, and `dev:stack` doesn't run or point at it. Since 2026-07-17 an in-memory fake
> (`apps/vox-pop-api/src/lib/antiphony-stub.ts`) serves the read/write surface
> the BFF calls, from a fixture keyed to the same ids/uids as
> `seed-dev-data.mjs` — so `/api/v1/prompts/*` and `/api/v1/replies/*` work
> locally and the verifications below **can** be driven. It's gated entirely by
> `VOXPOP_ANTIPHONY_STUB` (set by `dev:stack`) and is inert in every deployed env.
>
> Caveat when reporting results: you are verifying against fixture data, not a
> real Antiphony instance. Say so rather than implying a full end-to-end run.

## Prerequisites (hard requirements)

Run the preflight first — it fails fast with the exact fix for anything missing:

```bash
npm run doctor
```

- **Node 22** (see `.nvmrc`) — Node 25 crashes the BFF's `tsx` dev server
  (`shared/errors` ESM/CJS interop). `nvm use 22` or `volta install node@22`.
- **Nothing else.** No JDK, no Firebase CLI, no emulators — `npm run doctor`
  checks the Node version and that :8091 / :3000 / :3002 are free, and that is
  the whole list.

## Boot the stack

```bash
npm run dev:stack
```

Run it in the background (it stays up until killed). It migrates and seeds the
PGlite database, then starts the workspace package watchers, the BFF (:8091),
web (:3000) and public (:3002) under `concurrently`. Wait for **web on
http://localhost:3000** to respond before driving — a cold start takes ~40s,
and `[public]` is the last to become ready (~20s after the BFF).

> ⚠️ **You are an agent, so this one is aimed at you.** Astro 7 detects agentic
> environments (`am-i-vibing` — `CLAUDECODE`, `CURSOR_TRACE_ID` and friends) and
> daemonizes `astro dev` into a detached background process, exiting 0 in the
> foreground. Under `concurrently -k` that clean exit killed the BFF and web
> seconds after they came up, and left an untracked server holding :3002.
> `apps/public`'s dev script pins `ASTRO_DEV_BACKGROUND=1` to keep it in the
> foreground, so `dev:stack` is safe — but **do not work around a problem by
> running bare `astro dev`**, and if you ever see
> `Dev server running at … (pid N) / Stop: astro dev stop`, you have spawned a
> daemon that will outlive your session. Stop it with
> `npm exec -w @vox-pop/public -- astro dev stop`, not `Ctrl-C`.
> See `docs/local-dev.md` § Astro auto-daemonizes under an AI agent.

| Service | URL |
|---------|-----|
| Web dashboard | http://localhost:3000 |
| Public capture surface | http://localhost:3002 |
| BFF (vox-pop-api) | http://localhost:8091 |

## Authenticate

The dashboard is auth-gated. `dev-login` (an `apps/web` route on :3000) mints a
session cookie for the seeded `devtester` user — no SMS/email needed:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login   # sets the __session cookie
```

In a browser driver, POST it from the same context so the page inherits the
cookie (Playwright: `ctx.request.post('http://localhost:3000/api/auth/dev-login')`).

**`devtester` is on the free tier**, so paid features render their upsell rather
than the feature — call forwarding shows a Creator Pro card instead of the setup
wizard, and that is correct, not a broken stack. To see a gated feature
unlocked, sign in as the seeded `creator_pro` fixture instead:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login \
  -H 'content-type: application/json' -d '{"as":"pro"}'   # devpro / dev-pro-user-001
```

Verifying a gate means checking **both**: free renders the upsell, pro renders
the feature.

## Drive it (Playwright)

Chromium ships with the repo (`npx playwright install chromium` if missing). A
driver authenticates, navigates to `/dashboard`, and screenshots.

> The tab checks below run against the Antiphony **stub** fixture described at
> the top of this file, which `dev:stack` enables — so they are drivable as
> written. Report them as verified against fixture data, not a real Antiphony.
> Inputs are reachable by accessible label: `getByLabel('Search
> replies' | 'Search prompts' | 'Search people')`; the Replies status filter is
> `getByLabel('View')`.

- **Replies tab** — 2 replies from `devtester` with real transcription text.
  Search `guitar` → 1 match; `pineapple` → 1 match; `zzzqqq` → "No matches".
- **Performance tab** (`?tab=performance`) — 3 prompts; search `embarrassing` → 1.
- **People tab** (`?tab=people`) — `janereplies` listed; search `jane` → 1.

## Direct API spot-check (no browser)

```bash
# capture the __session cookie from dev-login, then:
curl -s 'http://localhost:8091/api/v1/replies/search?q=guitar' \
  -H "Authorization: Bearer <session-cookie>"   # → { data: { items: [1 reply] } }
```

## Notes

- Dev env is committed at `apps/web/.env.development` — no setup needed.
- The PGlite database lives at `./.pglite/dev`; delete it to reset, then re-run
  `npm run seed:dev -w @vox-pop/api`.
- Full troubleshooting + individual-piece commands: `docs/local-dev.md`.
- Audio playback won't work locally (seed audio URL points at a real bucket);
  irrelevant to search/filter/text verification.
