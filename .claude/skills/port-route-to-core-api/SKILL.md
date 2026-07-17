---
name: port-route-to-core-api
description: Port one /api/v1/* route handler from apps/web into apps/core-api as a Hono route, expanding the Firebase-wired CoreServices / *-dependencies bindings with whatever methods the endpoint transitively needs. Use when the user asks to "port <endpoint> to core-api", "add <endpoint> to the core service", or otherwise move another route off apps/web onto the standalone Hono service. Phase 4a of the decoupling migration — see specs/decoupling-migration.md § Phase 4.
---

# Port a route handler to core-api

One /api/v1/* endpoint at a time lifts from apps/web's Next.js Route Handler into apps/core-api's Hono service. Each port:

1. Identifies the service methods the endpoint calls (transitively — UserService.getUserData pulls in HydrationService if it hits a hydrate method)
2. Fills in those methods in `apps/core-api/src/adapters/outbound/firebase/*-dependencies.ts`, leaving everything else as throwing stubs
3. Adds the Hono route, registers it in `src/app.ts`, writes a vitest test
4. Ships as a Draft PR, addresses Gemini review in-code (not via web UI)

## Prerequisites (hard checks — do not skip)

1. `apps/core-api` scaffold exists (PR #336 merged). Verify by reading the first 20 lines of [`apps/core-api/src/app.ts`](../../../apps/core-api/src/app.ts). If missing, STOP — the scaffold has to land first.
2. The Firebase bootstrap + middleware port exists (PR #339 merged). Verify by reading [`apps/core-api/src/lib/firebase-admin.ts`](../../../apps/core-api/src/lib/firebase-admin.ts). If missing, STOP — middleware has to land first.
3. The parity endpoint exists at `apps/web/src/app/api/v1/...`. If the endpoint itself doesn't exist yet in apps/web, this skill does NOT apply — that's a new-endpoint design task, not a port.

If any prereq fails, explain what's missing and stop.

## Inputs

- **Route identifier**: the apps/web path, e.g. `/api/v1/resolve/[handle]`, `/api/v1/prompts/[promptId]`. User usually says this directly.
- **Or a method identifier** from serverProxy (e.g., `feeds.resolveHandle`) — translate to the apps/web route by reading `server-proxy-http.ts` for the URL template it uses.

## Step 0 — Verify the ledger row

Open [`specs/api-ledger.md`](../../../specs/api-ledger.md) and find the row for the `(method, path)` you're about to port. **The expected status is `gap`** (apps/web has it, core-api does not). If the row is missing entirely, or its status is something else (`parity`, `web-only-by-design`, `web-only-deferred`, `core-only`), STOP and resolve the discrepancy with the user before proceeding. See `memory/feedback_port_audit_method_level.md` for why batch-level tracking failed and per-method tracking is required.

If the row exists and is `gap`, read its `notes` and `request schema` columns — they often capture context the parity handler does not show inline (e.g. owner-aware projection rules, rate-limit class, idempotency expectations).

**Cross-check before trusting the ledger.** Run

```sh
grep -nE "^export (const|(async )?function) (GET|POST|PATCH|DELETE|PUT)" apps/web/src/app/api/v1/<path>/route.ts
```

and confirm the method export actually exists on the line cited in the row. If apps/web reports something contradictory — the file doesn't export the method the ledger says, or the method exists but isn't in the ledger — STOP. The ledger has drifted and needs a re-audit before any new port lands.

**Update the ledger as part of the port PR.** In the same commit that adds the Hono route, edit the matching row:

- Flip `status` from `gap` to `parity`.
- Fill in the `core-api file` column with the new path + line number (e.g. `apps/core-api/src/adapters/inbound/rest/foo.ts:42`).
- Adjust `request schema` / `response shape` if your port intentionally diverges (rare — usually parity is the goal).

## Step 1 — Read the parity handler

Read `apps/web/src/app/api/v1/<path>/route.ts`. Capture:

- **HTTP method** (GET / POST / PATCH / DELETE).
- **Path template** including param names.
- **Query params** — which `searchParams.get(...)` calls are made; Zod schema if any.
- **Body schema** (mutations) — which Zod schema validates the JSON or FormData payload.
- **Service calls** — which `promptService.X`, `userService.Y`, `feedService.Z`, etc.
- **Response shape** — typically `{ success: true, data: T }` with 404 for not-found cases.
- **Auth requirement** — does the apps/web handler call `getAuthenticatedUid(req)` and 401 on null (bearer-required), or branch on the result for owner-aware projection (bearer-optional)? This drives middleware choice in Step 5.

## Step 2 — Map transitive service dependencies

Follow the call chain into `packages/core/services/*.ts`. For each service method the handler calls, list:

- **Direct `this.deps.*` calls** — binding methods to implement.
- **Direct `this.services.*` calls** — peer services the CoreServices binding must wire.

For each peer service reached, recurse one level. Common surprises:
- `promptService.getPromptData` → `services.hydration.hydratePrompt` → `deps.loadUser` on the hydration binding.
- `organizationService.getOrganizationBySlug` → `services.hydration.hydrateOrganization` → `deps.countOrgMembers`.
- `feedService.resolveHandle` → `services.users.getUserData` → `services.organizations.getOrganizationBySlug` (fallback).

Output: a flat list of binding methods to implement across `users-dependencies.ts`, `prompts-dependencies.ts`, `organizations-dependencies.ts`, `hydration-dependencies.ts`, `replies-dependencies.ts`.

## Step 3 — Expand bindings

For each binding file in `apps/core-api/src/adapters/outbound/firebase/`:

- **If the file exists**: fill in the listed methods by copying the implementation from `apps/web/src/services/<binding>.ts` (same binding name). Adjust imports:
  - Drop `import 'server-only';` (core-api isn't a Next.js runtime).
  - Rewrite `@/lib/firebase/admin` → `../lib/firebase-admin.js`.
  - Rewrite `@/lib/logger` → `../lib/logger.js`; change Winston call sites to pino's structured-first form (`logger.warn({ requestId, key }, 'message')` instead of `logger.warn('message', { requestId })`).
  - Keep all other methods as throwing `notYetPorted(name)` stubs.
- **If the file doesn't exist**: create it following the template of `users-dependencies.ts` — type imports from `@vox-pop/core/services/<binding>`, a `notYetPorted` helper, implement only the listed methods, stub the rest.

Critical: do NOT port methods that aren't needed. Every stub is a future signal ("this binding has never been exercised"), whereas an unused impl is dead code that has to be re-validated on every refactor. Add methods incrementally as endpoints force them.

## Step 4 — Wire services in core-services-firebase

Edit `apps/core-api/src/adapters/outbound/firebase/core-services-firebase.ts`:

- If a new service is being wired (e.g., first time PromptService is reachable), import the class and construct the singleton at the bottom of the file.
- Replace the `notYetPorted` entries in the `firebaseCoreServices` aggregate for the methods the new endpoint uses, delegating to the singleton.
- **Preserve stubs for methods still not reached.** Only replace what's needed.

Module-load order note: if the new service's constructor reads `firebaseCoreServices` at module-load (not inside a method), a cycle can form. Use arrow-function delegation (`() => service.method(...args)`) in the aggregate — evaluates the singleton at call time, not at module-load. The existing binding already uses this pattern.

## Step 5 — Write the route handler

Create `apps/core-api/src/adapters/inbound/rest/<name>.ts`:

```typescript
import { Hono } from 'hono';
import { rateLimit, RATE_LIMITS } from '../middleware/rate-limit.js';
import { <service> } from '../services/core-services-firebase.js';

const app = new Hono();

app.get('/:<param>', rateLimit(RATE_LIMITS.<preset>), async (c) => {
    const <param> = c.req.param('<param>');
    const data = await <service>.<method>(<param>);
    return c.json({ success: true, data });
});

export { app as <name>Route };
```

Conventions:
- Rate limit preset matches apps/web's (read/write/auth/hourly/sensitive/burst/standard).
- Nested routes: for `/api/v1/users/:handle/prompts`, the route file owns the path tail (`/:handle/prompts`) and `app.ts` mounts it at `/api/v1/users`.
- Not-found semantics: if the service returns `null` and the endpoint should 404, return `c.json({ success: false, error: 'Not found' }, 404)`. Matches apps/web's pattern.
- Auth middleware: apply `requireAuth()` for bearer-required routes or `optionalAuth()` for bearer-optional / owner-aware projection. Both live in [`apps/core-api/src/middleware/auth.ts`](../../../apps/core-api/src/middleware/auth.ts) and verify Firebase ID tokens or session cookies under `Authorization: Bearer …`.
- Auth read inside the handler: `const viewerUid = c.get('viewerUid');` — type is `string` after `requireAuth()` (use `!` to assert), `string | null` after `optionalAuth()`. See `apps/core-api/src/adapters/inbound/rest/prompts.ts:102` for the canonical owner-aware branching pattern.

## Step 6 — Register in app.ts

Add the import and `a.route('/api/v1/<prefix>', <name>Route);` line to `apps/core-api/src/app.ts`. Routes register in registration order — doesn't matter for path-distinct routes.

## Step 7 — Write the test

Create `apps/core-api/src/adapters/inbound/rest/<name>.test.ts`. Model on `resolve.test.ts` — mock both `core-services-firebase` (to control the service return value) and `firebase-admin` (to satisfy the rate-limit middleware without real Firestore).

Required cases:
1. **Happy path** — service returns data; assert envelope is `{ success: true, data: <expected> }` and status is 200.
2. **Null / empty fallthrough** — service returns `null` or `[]`; assert the envelope shape matches apps/web's endpoint contract (`data: null` vs. 404 — see parity handler).
3. **Inbound X-Request-ID propagation** — set `x-request-id: <value>` header; assert response echoes it.
4. **Service throws** — mock rejects; assert 500 with `requestId` and hidden details.

Use unique arg values per test case — the rate-limit middleware's circuit-breaker state is module-level and can leak across tests if not careful.

## Step 8 — Verify

From repo root:

```bash
npm run typecheck -w @vox-pop/core-api
npm run build -w @vox-pop/core-api
npm run lint -w @vox-pop/core-api
npm run test -w @vox-pop/core-api -- --run
```

All four must be clean. If typecheck fails on a `shared/*` or `@vox-pop/core/*` import, check that `tsconfig.json` has `"moduleResolution": "Bundler"` (NodeNext breaks path aliases). If lint fails on a `*.mjs` file, confirm `eslint.config.mjs` has `globals: { ...globals.node }` in `languageOptions`.

## Step 9 — Commit + draft PR

```bash
git checkout -b feat/core-api-<endpoint-name>
git add apps/core-api/
git commit -m "feat(core-api): <METHOD> /api/v1/<path>"
git push -u origin HEAD
gh pr create --draft --base master --title "feat(core-api): <METHOD> /api/v1/<path>" --body "..."
```

PR body should include:
- Summary of what endpoint + what services wired
- Binding expansions (list of methods newly implemented)
- Test coverage summary (N cases covering …)
- Local verification results
- "What's next" link to the next planned endpoint PR

## Step 10 — Review workflow

After push, review the diff with Claude's own `/code-review` skill (add `--comment` to
post findings as inline PR comments). The Gemini Code Assist bot that used to review
pushes automatically was removed 2026-07-17 — don't wait for or fetch its comments.

For each finding:
- **Evaluate on merit** — apply what's genuinely right, push back where it's wrong in context.
- **Apply accepted fixes in a new commit** on the branch. Never use the GitHub web UI's "commit suggestion" — it's anchor-sensitive and has corrupted the file twice on this project.
- **Post a single summary comment** on the PR linking each thread to its resolution:

```bash
gh pr comment <N> --body "$(cat <<'EOF'
| Comment | Severity | Resolution | Commit |
| :--- | :--- | :--- | :--- |
| <one-line summary> | HIGH/MED | Accepted / Partial / Rejected + reason | \`<sha>\` |
EOF
)"
```

See the end of [the existing PR #339 summary comment](https://github.com/bbthorson/vox-pop/pull/339#issuecomment-4310141540) for the tone — short, specific, per-thread.

## Output to the user

Report:
- PR URL + draft status
- Files changed + line counts
- Verification results (typecheck/build/lint/test — all pass or not)
- Bundle size delta from esbuild output
- Gemini threads + resolutions if any came in

## Common gotchas

- **Schema parses for records need `id: doc.id` merged explicitly.** `OrganizationRecordSchema` and similar require `id` at the top level. Today's Firestore docs embed the id in the payload at write time, so `schema.parse(doc.data())` happens to work — but it breaks on legacy docs or any write path that skips embedding. Always use `schema.parse({ id: doc.id, ...doc.data() })`. Flagged by Gemini on #340.
- **Empty-string guards even when TS says `string`.** For doc-key methods like `getMemberRole(orgId, userId)`, `userId === ''` still type-checks but crashes Firestore's `doc('')` at build time. Add `if (!userId || !userId.trim()) return null/default;` at the top of each such method. Flagged by Gemini on #340.
- **Rate-limit circuit breaker must discriminate error types.** `consecutiveFailures++` on every Firestore error lets a single hot IP trip the global circuit by hammering their own bucket. The existing middleware checks the grpc error code and skips the counter for `ABORTED` (10) and `FAILED_PRECONDITION` (9). Don't "simplify" this back to a plain increment. Flagged by Gemini on #339.
- **Error-handler status cast uses `ContentfulStatusCode`.** Not a hand-enumerated union. `ServiceError` subclasses include 429, 500, etc. that a short union omits. See `apps/core-api/src/middleware/error-handler.ts`.
- **HydrationService has a keystone-shaped dep tree.** Almost every "real" service method hits hydration (hydratePrompt, hydrateOrganization, hydrateReply). Expect your first endpoint in a new domain (prompts, replies) to pull in the hydration-dep method too — don't budget as if only the direct service is needed.
- **PromptService.getPromptData uses `services.hydration.hydratePrompt`.** Which calls `this.deps.loadUser(authorId)`. So to port `/api/v1/prompts/{id}`, you need `loadUser` implemented in `hydration-dependencies.ts`. Plan the binding expansion accordingly.
- **Owner-aware projection.** Endpoints like `/api/v1/prompts/{id}` and `/api/v1/users/{handle}/prompts` branch on `viewerUid`. Use `optionalAuth()` middleware and read `c.get('viewerUid')` (`string | null`); branch on `viewerUid !== null && viewerUid === record.authorId` for the owner-only fields. Reference: `apps/core-api/src/adapters/inbound/rest/prompts.ts:102` (`/prompts/[promptId]`) and `apps/core-api/src/adapters/inbound/rest/users-prompts.ts:37` (`/users/[handle]/prompts`).
- **esbuild is the build tool, not tsc.** `npm run build -w @vox-pop/core-api` runs `node esbuild.config.mjs`, which bundles the workspace deps (`@vox-pop/core`, `@vox-pop/shared`) inline. `tsc` is used only for typecheck (`tsc --noEmit`). If you find yourself adding a tsc-emit step, you've gone off-script.
- **No React `cache()` wrappers.** Apps/web wraps some peer-service lookups with `cache()` for RSC per-render dedup. Core-api isn't an RSC runtime — don't copy those wrappers. If a single endpoint surfaces an N+1, reintroduce request-scoped batching via Hono context at that point.
- **Don't use the GitHub web UI "commit suggestion" button.** It's anchor-sensitive and has corrupted files twice on this project by replacing the wrong line. Always apply Gemini's suggestions manually via `Edit` on your branch.
- **Firebase Admin is CommonJS.** `import { credential } from 'firebase-admin'` fails at runtime ("Named export not found"). Destructure from the default import instead: `import admin from 'firebase-admin'; const { credential } = admin;`. Submodule imports like `from 'firebase-admin/firestore'` work fine because they have their own ESM entry.
- **Mock `firebase-admin` in tests.** Rate-limit middleware reads `getAdminDb` at call time; even if your route doesn't touch Firestore, the middleware does. Minimal mock: `runTransaction` returns `false` (not limited), `collection().doc()` returns `{}`. See `resolve.test.ts` for the shape.
- **Workspace dependency resolution: use `moduleResolution: "Bundler"`.** NodeNext requires explicit `.js` extensions on path-aliased imports and breaks `shared/errors` resolution. Bundler mode works with both esbuild (build) and vitest (test) and matches apps/web's pattern.
