# Local Development Runbook

How to run Vox Pop locally against the Firebase emulators. The dashboard is a
pure HTTP client of `apps/core-api` (Phase 4a decoupling), so a working local
session needs **four things up and wired together**: the emulators, core-api,
the web app, and seed data. `npm run dev:stack` does all of it in one command.

## TL;DR

```bash
npm run doctor       # check prerequisites (optional — dev:stack runs it first)
npm run dev:stack    # emulators + core-api + web + seed, all wired
```

Then open http://localhost:3000 and sign in locally:

```bash
curl -X POST http://localhost:3000/api/auth/dev-login   # session for seeded `devtester`
```

`Ctrl-C` tears the whole stack down.

## Prerequisites

| Requirement | Why | Check |
|-------------|-----|-------|
| **Node 22** (see `.nvmrc`) | Node 25 crashes core-api's `tsx` dev server on a `shared/errors` ESM/CJS interop error | `node -v` |
| **JDK 17+ on `PATH`** | The Firebase emulators run on the JVM | `java -version` |
| **Firebase CLI** | Emulator lifecycle (`firebase-tools` devDependency) | `npx firebase --version` |
| Free ports | 8080/9099/9199/4400 (emulators), 8090 (core-api), 3000 (web) | `npm run doctor` |

`npm run doctor` (`scripts/preflight.mjs`) checks all of these and prints the
exact fix for anything missing.

## Ports

| Service | Port | Notes |
|---------|------|-------|
| Web (Next.js) | 3000 | `next dev` default |
| core-api (Hono) | 8090 | **not** 8080 — the firestore emulator owns 8080 |
| Firestore emulator | 8080 | |
| Auth emulator | 9099 | |
| Storage emulator | 9199 | |
| Emulator UI | 4000 | inspect seeded data |

## Environment

`apps/web/.env.development` is **committed** (emulator-only fakes, no real
secrets) and loaded automatically by `next dev`. It sets emulator mode and
points the web app at core-api on `:8090`. core-api gets its env (`PORT=8090`,
`VOXPOP_USE_EMULATOR=true`) inline from the `dev:stack` script.

To run against a **real** Firebase project instead, create a gitignored
`apps/web/.env.local` (it overrides `.env.development`) from `apps/web/.env.example`.

Everything aligns on project id **`vox-pop-simple`** (the `.firebaserc` default
and every admin-SDK fallback). The project id must match across emulators, seed,
core-api, and web or session-cookie `aud` verification fails.

## Seed data

`npm run seed:dev -w @vox-pop/web` (run automatically by `dev:stack`) is
idempotent and writes:

- `devtester` (uid `dev-test-user-001`) — the inbox owner; `dev-login` signs in as this user
- `janereplies` (uid `seed-user-jane`) — a second person, so the People tab has a non-self replier
- 3 prompts; 3 replies on the "embarrassing" prompt (2 from devtester, 1 from Jane)
- **Reply transcriptions live in the enrichment namespace** (`enrichments/replies/items/{id}`),
  the post-Stage-4 read path. Writing them on the canonical `ReplyRecord` would be
  silently stripped on read and reply search would match nothing.

This makes reply search verifiable locally: search `guitar` → 1 match,
`pineapple` → 1 match.

## Running pieces individually

If you need one service in isolation (emulators must be up first):

```bash
# emulators only
npx firebase emulators:start --only auth,firestore,storage --project vox-pop-simple

# core-api against emulators (note the non-default port)
PORT=8090 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/core-api

# web
npm run dev
```

## Troubleshooting

- **`npm run doctor` fails on Node** — install Node 22: `nvm install 22 && nvm use 22`,
  or `volta install node@22` (the repo has a Volta pin so it auto-selects).
- **`java -version` not found** — on macOS the Homebrew JDK is often unlinked:
  `export PATH="/opt/homebrew/opt/openjdk@17/bin:$PATH"` (add to your shell profile),
  or `brew install openjdk@17`.
- **Port already in use** — `npm run doctor` names the PID holding each port.
- **Replies show "Transcription pending…" / reply search returns nothing** —
  the seed didn't write the enrichment docs. Re-run `npm run seed:dev -w @vox-pop/web`
  against a running emulator.
- **`npm run dev -w @vox-pop/core-api` crashes with `does not provide an export named 'ServiceError'`** —
  you're on Node 25. Switch to Node 22.
