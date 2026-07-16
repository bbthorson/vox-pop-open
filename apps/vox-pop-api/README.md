# @vox-pop/api (BFF Gateway)

A lightweight [Hono](https://hono.dev) application serving as the Backend-for-Frontend (BFF) composition gateway for the Vox Pop platform.

---

## Purpose & Boundaries

The BFF acts as a client composition hub and proxy layer:
1. **Composes Client Views**: Aggregates canonical posts and profiles fetched from the Antiphony platform (`api.antiphony.dev`) with local app-enrichments (CRM notes, screening rules, user activity).
2. **PII Isolation Seam**: Phone-OTP authentication and responder contact numbers are managed strictly in the BFF database/session layer and never sent upstream to Antiphony.
3. **Telephony Egress**: Integrates the phone door and connector config controls.
4. **Closed-Source Tier**: Lives in the proprietary section of the monorepo; never imports `@antiphony/core`.

---

## Environment Variables

| Variable | Dev Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8091` | Local server port. |
| `VOXPOP_USE_EMULATOR` | `true` | When true, points Auth/Firestore/Storage clients at the local Firebase emulator suite. |
| `SYSTEM_AUTH_TOKEN` | `local-dev-system-secret-12345678` | Secret shared with twilio/telephony connectors to authorize webhook ingress. |
| `ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:3002` | CORS-allowlist origin URLs for browser clients. |
| `GCLOUD_PROJECT` | `vox-pop-simple` | Google Cloud project ID for emulation/deploy. |

---

## Development & Operations

### Run locally
To run the BFF API in watch mode:
```bash
npm run dev -w @vox-pop/api
```

### Run Tests
Verification tests use the in-memory/mock Firebase environments:
```bash
npm run test -w @vox-pop/api
```

### Build & Package
Build compiles TypeScript to `dist/index.js` using esbuild:
```bash
npm run build -w @vox-pop/api
npm run start -w @vox-pop/api
```
