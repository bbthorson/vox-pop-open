---
name: extract-tier-2-service
description: Spin up a new tier-2 backend service as its own `apps/<service>/` Hono deployable. Use when extracting a real-time backend concern (door / channel adapter / commercial enrichment / identity merging) out of apps/web (or functions/) into its own deployable per `specs/data-separation.md` § 5. Examples — extracting IVR/telephony to `apps/telephony/`, peeling CRM into `apps/relationships/`, creating `apps/billing/` for Stripe integration. Does NOT apply to async event-driven work — that stays in `functions/`.
---

# Extract a tier-2 service

Tier-2 backends (per `specs/data-separation.md` § 5) are real-time HTTP services that own one concern: a door (Twilio webhooks, embed widget server), an identity/CRM service, billing, etc. Each is its own `apps/<service>/` deployable, modeled on `apps/core-api/`. This skill walks through the extraction.

**Async / event-driven work is NOT a tier-2 service in this sense.** That work stays in `functions/` (Cloud Functions, Firestore-triggered). This skill is for **synchronous HTTP** workloads where Cloud Functions cold-start would hurt latency (Twilio webhooks, Stripe webhooks, real-time identity reconciliation).

## Prerequisites (hard checks — don't skip)

1. **Read `specs/data-separation.md` § 5** to confirm the concern you're extracting genuinely belongs in tier 2 — not tier 1 (core-api) or tier 3 (apps/web).
2. **Confirm the concern isn't currently solved by `functions/`.** If it is, the right move may be reshaping the Cloud Functions code rather than spinning up a Hono service. Async + event-driven → stay in functions/. Synchronous + HTTP → extract.
3. **Confirm at least 2-3 endpoints / methods** justify a new deployable. Less than that, leave the code in apps/web until the surface grows.

If any prereq fails, explain what's missing and stop.

## Inputs

- **Service name** (e.g., `telephony`, `identity`, `billing`). Lowercase, single word, matches `apps/<service>/`.
- **Source location** the code is moving from. Usually one of:
  - `apps/web/src/services/<name>/` + `apps/web/src/app/api/v1/webhooks/<name>/*` (most common)
  - Part of `functions/src/` if extracting from async
  - Greenfield (no existing implementation; rarer)
- **Concern statement** — one sentence on what this service owns. Goes into the README header.

## Step 1 — Scaffold the directory structure

Mirror `apps/core-api/`. Use that as the canonical template (read its file tree before starting).

```
apps/<service>/
├── apphosting.yaml             # Firebase App Hosting config; copy from apps/core-api with adjustments
├── package.json                # @vox-pop/<service> workspace package
├── tsconfig.json               # extends root tsconfig
├── vitest.config.ts            # if tests run via npx vitest in this workspace
└── src/
    ├── app.ts                  # Hono app, route registration
    ├── routes/                 # per-resource route files
    ├── services/               # service classes + Firebase-backed deps bindings
    ├── lib/                    # shared utilities (firebase-admin, logger, etc.)
    └── middleware/             # auth, rate-limit, error handlers
```

**Important — runtime requirements:** Node ≥ 22 + ESM + `nodenext` module resolution. Copy from `apps/core-api/package.json` + `apps/core-api/tsconfig.json` verbatim and adjust the package name. Don't invent your own build config.

## Step 2 — Adapt `apphosting.yaml`

Copy `apps/core-api/apphosting.yaml`. Adjust:

- **`minInstances`** — start at 0 for low-traffic services; bump if latency budget demands warm instances.
- **`env`** entries — most secrets (Firebase admin SA, GCLOUD_PROJECT) carry over. Service-specific secrets (Twilio account SID, Stripe key, etc.) get added here.
- **`ALLOWED_ORIGINS`** — only if the service is callable cross-origin by a browser (e.g., embed-door service). Twilio webhook services don't need CORS.

## Step 3 — Move the code

For each method/endpoint that's moving:

1. **Read its current implementation** in the source location.
2. **Adapt the route handler**: rewrite as a Hono route (`app.get('/path', requireAuth(), async (c) => { ... })`) using the same shape as `apps/core-api/src/adapters/inbound/rest/*.ts`.
3. **Adapt the service**: if the source was a class with `Service` + `Dependencies` shape, copy both. The interface lives in `packages/hosted/services/<name>-dependencies.ts` (this skill is specifically for tier-2 services; tier-1 interfaces would go in `packages/core/` but those aren't this skill's target); the Firebase-backed binding lives in `apps/<service>/src/services/`.
4. **Adapt the Firestore deps binding**: same pattern as `apps/core-api/src/adapters/outbound/firebase/replies-dependencies.ts` — Firebase Admin SDK calls with Zod-validated parse helpers.
5. **Adapt tests**: copy + update import paths.

**Cross-tier service calls.** If your tier-2 service needs to call core-api (e.g., telephony's webhook handler creates a Reply record in core-api), do it over HTTP — same as apps/web does. NEVER reach into core-api's Firestore directly from a tier-2 service. The data-separation rule depends on this discipline.

## Step 4 — Update the source location

In the directory that USED to host the code:

1. Delete the moved files.
2. Delete any routes that were mounting the old code (apps/web's `app/api/v1/webhooks/sip/...` etc.).
3. Update any callers — e.g., if apps/web had a config-UI route that wrote to the old service's Firestore docs, redirect it to call the new tier-2 service over HTTP (or move the config-UI route into the new service if it logically belongs there).
4. Update `apps/web/.env.example` and `apphosting.yaml` to set `<SERVICE>_BASE_URL` so apps/web (and other callers) know where to find the new service in dev + prod.

## Step 5 — Wire up the new App Hosting backend

Two manual steps the user does (you can't):

1. **Create the App Hosting backend** in the Firebase console: project → App Hosting → "Create backend" → connect to the same repo, set source directory to `apps/<service>`, set branch tracking to `master`, set service account.
2. **Add any new secrets to Secret Manager** (Twilio creds, etc.) referenced in `apphosting.yaml`.

Write these as "manual steps for the user" in the PR description.

## Step 6 — Update Firestore security rules

If your tier-2 service writes to a new collection namespace (e.g., `enrichments/<resource>/items/*` or `phone_registrations/*`):

1. Add a rule block in `firestore.rules` denying all client reads/writes (the service's Admin SDK bypasses these — the rule is for *clients*).
2. Verify the existing canonical-record rules still hold (especially if the tier-2 service writes to canonical records from outside core-api — which it shouldn't, but easy to slip).

## Step 7 — Update specs

When the extraction lands, the architecture changes. Per [`specs/data-separation.md`](../../../specs/data-separation.md) § 5, update:

- **`specs/data-separation.md`** itself — move the service from "future apps/" to "current apps/", update the directory diagram + per-feature classification table.
- **`specs/architecture.md`** § "Three-Tier Topology" — add the new deployable to the tier-2 row.
- **`CLAUDE.md`** Agent Navigation Guide — add a one-line entry for the new service's design if it has a spec; otherwise leave alone.

Use the `update-specs-after-arch-change` skill to drive this — it's a checklist.

## Step 8 — Verification

Local:

```bash
npm install                                  # picks up the new workspace
npm run typecheck --workspaces
npm run lint -w @vox-pop/<service>
npx vitest run -w @vox-pop/<service>
```

Deploy-readiness:

```bash
# Confirm the apphosting.yaml resolves
cd apps/<service> && cat apphosting.yaml
# Confirm the build command works
npm run build -w @vox-pop/<service>
```

## Step 9 — Open the PR

Use the PR description to lay out:

- **Summary**: one paragraph on what the service owns + why it's its own deployable.
- **Source-of-truth**: link to `specs/data-separation.md` § 5.
- **Manual steps required to deploy** (Step 5 above): the user can't do these for you.
- **Test plan**: typecheck + lint + tests passing, deploy verification once App Hosting backend exists.

Mark it Draft until the manual deploy steps are done — the PR shouldn't be merged before the backend exists in Firebase, or `<SERVICE>_BASE_URL` references in the apps/web config break.

## Common gotchas

- **The package name in `package.json` MUST be `@vox-pop/<service>`** — the workspaces config keys off this. If you name it something else, `npm run -w` won't find it.
- **`tsconfig.json` `module` setting**: `nodenext`. Don't use `esnext` or `commonjs` — Firebase App Hosting expects Node-native ESM resolution.
- **CORS only if browsers call directly.** Most tier-2 services are called server-to-server (apps/web RSC → tier-2; or webhook origins like Twilio). CORS configuration only matters when a browser hits the service cross-origin.
- **Firebase project + GCLOUD_PROJECT**: must be `vox-pop-simple` (or whatever the local dev project is). Set in `apphosting.yaml` env block.
- **Auth model**: most tier-2 endpoints use either no auth (Twilio webhooks, verified by signature) or service-to-service auth (apps/web's RSC forwards a session cookie via Bearer). Decide before you write the route handlers; it determines middleware shape.
- **Don't write to canonical records from tier 2 directly.** Call core-api over HTTP. The whole open-core / commercial separation depends on this.
- **Test using `vi.mock` for Firebase Admin** — don't try to spin up a real Firestore in unit tests. Integration tests with the Firebase emulator are a separate workflow (and currently flaky per the project's emulator pain).
