# @vox-pop/api (BFF Gateway)

A lightweight [Hono](https://hono.dev) application serving as the Backend-for-Frontend (BFF) composition gateway for the Vox Pop platform.

---

## Purpose & Boundaries

The BFF acts as a client composition hub, session authority, and proxy layer:
1. **Composes Client Views**: Aggregates canonical posts and profiles fetched from the Antiphony platform (`api.antiphony.dev`) with local app-enrichments (CRM notes, screening rules, user activity, AI scores).
2. **PII Isolation Seam**: Phone-OTP authentication and responder contact numbers are managed strictly in the BFF datastore and session layer and never sent upstream to Antiphony.
3. **Session Authority**: Issues and verifies Ed25519 session JWTs and rotating refresh tokens for browser and native clients.
4. **App Data Store**: Persists app data in Neon Postgres (or in-process PGlite locally) and staged audio in Cloudflare R2.
5. **AI Enrichment**: Scores reply transcripts (sentiment, energy, engagement) with Cloudflare's Clef decision model through the Workers AI `AI` binding (`@cf/cloudflare/clef-flash`; `CLEF_MODEL=clef` for the larger model). It does not transcribe — transcripts come from Antiphony (`embed.transcript`).

---

## Environment Variables

| Variable | Dev Default | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | `pglite://./.pglite/dev` | Connection string for Postgres/Neon or local PGlite. |
| `PORT` | `8091` | Local server port. |
| `VOXPOP_LOCAL_DEV` | `true` | When true, enables local dev routes and stubs. |
| `SYSTEM_AUTH_TOKEN_WEB`, `_PUBLIC`, `_TELEPHONY`, `_OPS` | `local-dev-system-secret-<caller>-12345678` | One secret per caller of the `/api/v1/system/*` routes; the token a caller presents is how the BFF knows who it is, and each route names the callers it accepts (`src/middleware/system-auth.ts`, `docs/system-api.md` § Per-caller secrets). The old shared `SYSTEM_AUTH_TOKEN` is not read. |
| `APP_DID_SIGNING_KEY` | — | The app DID's private P-256 JWK. Every Antiphony call carries a short-lived JWT signed with it (`src/lib/antiphony-service-auth.ts`); unset, upstream calls are refused. Replaced `ANTIPHONY_SERVICE_TOKEN`, which nothing reads. |
| `ANTIPHONY_SERVICE_PUBLIC_KEY` | — | Optional pin for the P-256 Multikey that verifies Antiphony's ES256-signed webhooks (`POST /api/v1/webhooks/antiphony`). Unset, the key is read from Antiphony's `/.well-known/did.json` (`#atproto`) and cached for an hour; if neither is available the receiver answers 503. |
| `ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:3002` | CORS-allowlist origin URLs for browser clients. |
| `SESSION_JWT_PRIVATE_KEY` | *(ephemeral key in dev)* | Ed25519 private JWK used to sign session tokens. |

---

## Development & Operations

### Run Locally
To run the BFF API in isolation:
```bash
DATABASE_URL='pglite://./.pglite/dev' npm run dev -w @vox-pop/api
```
Or run the full stack via `npm run dev:stack` from the repository root.

### Run Tests
Tests run using an isolated in-memory PGlite instance:
```bash
npm run test -w @vox-pop/api
```

### Database Migrations & Seeding
```bash
DATABASE_URL='pglite://./.pglite/dev' npm run migrate -w @vox-pop/api
DATABASE_URL='pglite://./.pglite/dev' npm run seed:dev -w @vox-pop/api
```

### Build
Build compiles TypeScript to `dist/index.js` using esbuild:
```bash
npm run build -w @vox-pop/api
```
