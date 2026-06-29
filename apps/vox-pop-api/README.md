# @vox-pop/api — Vox Pop BFF

App-layer composition service (Hono). The **single origin** `apps/web` talks to.

```
[apps/web] ──► [@vox-pop/api (BFF)] ──HTTP──► api.antiphony.dev   (posts/audio)
                  owns Vox Pop app data:  ├──► apps/telephony      (connectors)
                  connectors, orgs,       ├──► apps/relationships  (people/CRM)
                  screening, channels,    └──► 3rd-party enrichment
                  notifications, app-enrichment
```

## The load-bearing rule

This service **calls Antiphony, it does not replicate it.** It may import
`@antiphony/shared` (wire contracts) and `@vox-pop/hosted` (app-layer domain
services), but **never `@antiphony/core`** — that's the Antiphony
implementation, and importing it would run Antiphony's data layer in-process.
The ban is enforced in `eslint.config.mjs` (`no-restricted-imports`).

It *does* keep `firebase-admin`: it owns Vox Pop's own Firestore data directly.
It is **not** a thin stateless gateway.

## Status

**A1 scaffold** — boots with health endpoints only; route surface is empty.
App-layer route families are lifted out of `apps/core-api` one PR at a time in
A3; the Antiphony HTTP client lands in A4. See `specs/vox-pop-bff.md` for the
full plan, the route-ownership split, and the identity seam.

## Commands

```bash
npm run dev       -w @vox-pop/api   # tsx watch (PORT defaults to 8080)
npm run typecheck -w @vox-pop/api
npm run lint      -w @vox-pop/api
npm run test      -w @vox-pop/api
npm run build     -w @vox-pop/api   # esbuild → dist/index.js
```

Closed source — **not** part of the public Antiphony mirror (`SUBTREES`).
