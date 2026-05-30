# Auto-Generated API Reference via @hono/zod-openapi — Plan

> **Status: ✅ Complete (2026-05-29).** All five PRs shipped — see the table in § 3. The OpenAPI spec is generated from Zod schemas on every `apps/core-api` build, lives at `apps/core-api/openapi.json` (28 paths after PR #517's `atproto-uri` addition), and renders via Scalar at `docs.phonicfactory.com/api/reference/`.
> **Owner:** Open-core API surface — work lands on private master, syncs to public.
> **Scope:** `apps/core-api/src/adapters/inbound/rest/*.ts` + docs site embedding.

---

## 1. Goal

Generate an OpenAPI 3 spec from the Zod schemas already defined in `apps/core-api/src/adapters/inbound/rest/*.ts`, embed it via [Scalar](https://scalar.com/) on the public docs site at `docs.phonicfactory.com/api/overview`. Replaces the current placeholder page with a live per-endpoint reference.

**Why generated, not hand-written:**
1. Single source of truth — the same Zod schema validates the wire format and generates the docs. Schema drift becomes impossible.
2. Open-core enforcement by construction — the OpenAPI emitter only sees routes registered in `apps/core-api`. Hosted-only routes (IVR, atproto OAuth, etc.) physically can't appear in the spec.

---

## 2. The migration shape

`@hono/zod-openapi` requires converting routes from:

```ts
app.get('/me', requireAuth(), async (c) => { ... });
```

to:

```ts
const getMeRoute = createRoute({
  method: 'get',
  path: '/me',
  middleware: [requireAuth()],
  responses: {
    200: { content: { 'application/json': { schema: ProfileViewSelfSchema } }, description: 'Authenticated user profile' },
    401: { description: 'Not authenticated' },
  },
});
app.openapi(getMeRoute, async (c) => { ... });
```

Slightly more verbose, but the metadata is now load-bearing for docs. Worth it.

---

## 3. Sub-PRs (one per endpoint family)

**Public-doc scope (decided 2026-05-30):** only the four core resources
appear in the published OpenAPI spec — `/users`, `/prompts`, `/replies`,
`/auth`. Utility / transport / OAuth-integration routes (`/audio`,
`/resolve`, `/rss`, `/atproto` OAuth flow) stay as plain Hono routes —
they keep working at runtime but are intentionally omitted from
`openapi.json`. They're either transport plumbing (audio proxy +
uploads), discovery utilities (resolve, RSS parsing), or origin-coupled
OAuth handshakes — none of which a third-party client needs to call.

| # | PR scope | Routes | Status |
|---|---|---|---|
| 1 | Toolchain pilot: `/users/*` | users.ts (list, GET :handle), users-me.ts (GET/PATCH /me, /me/organizations, /me/delete, /me/handle, /me/handle/available), users-actions.ts (switch-org), users-prompts.ts, users-profile.ts | Merged (#504) |
| 2 | `/prompts/*` | prompts.ts, prompts-public.ts, prompts-replies.ts | Merged (#505) |
| 3 | `/replies/*` | replies.ts, replies-search.ts, replies-feed.ts | Merged (#506) |
| 4 | `/auth/*` (+ info description) | atproto.ts (just `disconnect`; OAuth callback/authorize/client-metadata stay plain Hono). Adds Authentication + Envelope narrative to `info.description`. | This PR |
| 5 | Docs site: embed Scalar | `vox-pop-core/docs/src/components/ApiReference.astro` reading `openapi.json` | Merged (`vox-pop-core#3`) |

PR 1 is the toolchain pilot — gets `@hono/zod-openapi` installed, sets up the `openapi.json` build step, validates the workflow on a small surface before fanning out.

---

## 4. Build step

`apps/core-api/scripts/generate-openapi.ts`:

```ts
import { app } from '../src/app.js';
import fs from 'node:fs';

const a = app();  // factory pattern
const spec = a.getOpenAPIDocument({
  openapi: '3.0.0',
  info: { title: 'Vox Pop Core', version: '0.1.0' },
});
fs.writeFileSync('openapi.json', JSON.stringify(spec, null, 2));
```

Wired into `npm run build -w @vox-pop/core-api`. The generated `openapi.json` is committed (so the docs site can read it during its build without spinning up core-api).

Alternative: serve `openapi.json` at runtime from `GET /api/v1/openapi.json` and have the docs site fetch it at build time. Either works; build-time emission is more cacheable.

---

## 5. Docs site embed

The docs site (`vox-pop-core/docs/`) currently has a placeholder at `src/content/docs/api/overview.md`. Convert to a custom Astro page that mounts Scalar reading the committed `openapi.json`:

```astro
---
import { Scalar } from '@scalar/api-reference-component';
import openapi from '../../../../apps/core-api/openapi.json';
---
<Scalar spec={openapi} />
```

(Path resolves through the workspace tree — since `docs/` is at the repo root of `vox-pop-core`.)

---

## 6. Migration order within a sub-PR

Per family:

1. Install `@hono/zod-openapi` if not already added.
2. For each route in the family, convert to `createRoute` + `app.openapi` form.
3. Add OpenAPI metadata: description, response schemas, error codes, examples where useful.
4. Run tests — existing route handler tests should pass unchanged because the runtime behavior is identical.
5. Regenerate `openapi.json` and commit.

---

## 7. Out of scope

- **Apps/web's API surface.** The hosted-product endpoints in apps/web (organizations CRUD, people CRM, notifications, /users/me/inbox if it comes back) are NOT in the open-core spec by design. They stay in `docs/API.md` as an internal reference.
- **Transport/utility namespaces** — `/audio/*`, `/resolve`, `/rss/parse`, and the OAuth-flow halves of `/atproto/*` (authorize / callback / client-metadata.json). These stay as plain Hono routes — they keep working but don't appear in the public spec. Documenting transport plumbing for third-party clients adds noise without adding capability.
- **System-auth namespaces** — `/system/*` (rate-limit-check, atproto-state, auth/mint-session-cookie, users/:uid/bluesky-identity, replies). Internal apps/web ↔ core-api glue; not for external consumption.
- **Versioning.** v1 is the only version today; OpenAPI handles that fine via the `info.version` field. When v2 lands (e.g., AT Proto record format), we generate a separate spec.

---

## 8. Effort

- PR 1 (pilot): ~4 hours.
- PRs 2-4 (route family conversions): ~3 hours each = 9 hours.
- PR 5 (docs site embed): ~1 hour.

Total: ~1.5 days. Can be paced one PR at a time.
