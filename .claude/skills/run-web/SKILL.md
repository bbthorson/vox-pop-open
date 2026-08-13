---
name: run-web
description: Launch the Vox Pop web dashboard locally (emulators + BFF + web + seed) and drive it in a browser. Use when asked to run, start, screenshot, or manually verify the app — anything that needs the dashboard actually rendering with data. The dashboard is a pure HTTP client of the BFF, so a single server is never enough; this skill brings up the whole wired stack and authenticates via dev-login. The built-in /run and /verify skills should defer to this.
---

# Run the Vox Pop web app locally

The dashboard (`apps/web`) renders nothing useful without the full stack behind
it: Firebase emulators + the BFF (`apps/vox-pop-api`, on :8091) + seed data. One
command brings it all up.

> ℹ️ **Prompt/reply data comes from a local stub, not real Antiphony.**
> Post-Stream-4 E2 the canonical prompt/reply store is the standalone
> **Antiphony** service, not this repo's Firestore, and `dev:stack` doesn't run
> or point at it. Since 2026-07-17 an in-memory fake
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
- **JDK 21+ on `PATH`** — emulators need a JVM, and firebase-tools refuses any
  JDK older than 21. macOS Homebrew JDK is often unlinked:
  `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"`.

## Boot the stack

```bash
npm run dev:stack
```

Run it in the background (it stays up until killed). It boots the emulators,
seeds data, then starts the BFF (:8091) and web (:3000) under `concurrently`.
Wait for **web on http://localhost:3000** to respond before driving.

| Service | URL |
|---------|-----|
| Web dashboard | http://localhost:3000 |
| BFF (vox-pop-api) | http://localhost:8091 |
| Emulator UI | http://localhost:4000 |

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

> The tab checks below assume prompt/reply data is being served — which, per the
> #10 note above, it currently is **not** without Antiphony wired in. Treat them
> as what to verify *once #10 is resolved* (or against a stack pointed at a real
> Antiphony). Inputs are reachable by accessible label: `getByLabel('Search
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
#                                                   (503 today — see the #10 note)
```

## Notes

- Project id is `vox-pop-simple` everywhere (emulators, seed, BFF, web).
- Emulator dev env is committed at `apps/web/.env.development` — no setup needed.
- Full troubleshooting + individual-piece commands: `docs/local-dev.md`.
- Audio playback won't work locally (seed audio URL points at a real bucket);
  irrelevant to search/filter/text verification.
