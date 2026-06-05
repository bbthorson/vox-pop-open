---
name: run-web
description: Launch the Vox Pop web dashboard locally (emulators + core-api + web + seed) and drive it in a browser. Use when asked to run, start, screenshot, or manually verify the app — anything that needs the dashboard actually rendering with data. The dashboard is a pure HTTP client of core-api, so a single server is never enough; this skill brings up the whole wired stack and authenticates via dev-login. The built-in /run and /verify skills should defer to this.
---

# Run the Vox Pop web app locally

The dashboard (`apps/web`) renders nothing useful without the full stack behind
it: Firebase emulators + `apps/core-api` (on :8090) + seed data. One command
brings it all up.

## Prerequisites (hard requirements)

Run the preflight first — it fails fast with the exact fix for anything missing:

```bash
npm run doctor
```

- **Node 22** — Node 25 crashes core-api's `tsx` dev server (`shared/errors`
  ESM/CJS interop). `nvm use 22` or `volta install node@22`.
- **JDK on `PATH`** — emulators need a JVM. macOS Homebrew JDK is often unlinked:
  `export PATH="/opt/homebrew/opt/openjdk@17/bin:$PATH"`.

## Boot the stack

```bash
npm run dev:stack
```

Run it in the background (it stays up until killed). It boots the emulators,
seeds data, then starts core-api (:8090) and web (:3000) under `concurrently`.
Wait for **web on http://localhost:3000** to respond before driving.

| Service | URL |
|---------|-----|
| Web dashboard | http://localhost:3000 |
| core-api | http://localhost:8090 |
| Emulator UI | http://localhost:4000 |

## Authenticate

The dashboard is auth-gated. `dev-login` mints a session cookie for the seeded
`devtester` user — no SMS/email needed:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login   # sets the __session cookie
```

In a browser driver, POST it from the same context so the page inherits the
cookie (Playwright: `ctx.request.post('http://localhost:3000/api/auth/dev-login')`).

## Drive it (Playwright)

Chromium ships with the repo (`npx playwright install chromium` if missing). A
driver authenticates, navigates to `/dashboard`, and screenshots. What the seed
guarantees you can check:

- **Replies tab** — 2 replies from `devtester` with real transcription text.
  Search `guitar` → 1 match; `pineapple` → 1 match; `zzzqqq` → "No matches".
- **Performance tab** (`?tab=performance`) — 3 prompts; search `embarrassing` → 1.
- **People tab** (`?tab=people`) — `janereplies` listed; search `jane` → 1.

Inputs are reachable by accessible label: `getByLabel('Search replies' | 'Search
prompts' | 'Search people')`; the Replies status filter is `getByLabel('View')`.

## Direct API spot-check (no browser)

```bash
# capture the __session cookie from dev-login, then:
curl -s 'http://localhost:8090/api/v1/replies/search?q=guitar' \
  -H "Authorization: Bearer <session-cookie>"   # → { data: { items: [1 reply] } }
```

## Notes

- Project id is `vox-pop-simple` everywhere (emulators, seed, core-api, web).
- Emulator dev env is committed at `apps/web/.env.development` — no setup needed.
- Full troubleshooting + individual-piece commands: `docs/local-dev.md`.
- Audio playback won't work locally (seed audio URL points at a real bucket);
  irrelevant to search/filter/text verification.
