---
name: port-serverproxy-method
description: Port one serverProxy method from in-process to HTTP transport, as part of the Phase 3.1 step 2 decoupling migration. Use when the user asks to "port <method> to HTTP", "add HTTP transport for <method>", or otherwise extend `apps/web/src/lib/api/server-proxy-http.ts` to cover another method from `server-proxy-inprocess.ts`. Handles the URL/cache/allowNull decision, adds the test block, and runs the verification commands.
---

# Port a serverProxy method to HTTP

One serverProxy method at a time gets lifted from the in-process impl onto the HTTP transport. This skill handles the wiring — read the prereqs below, then follow the steps in order.

## Prerequisites (hard checks — do not skip)

1. The HTTP transport infrastructure exists. Verify by reading the first 10 lines of [`apps/web/src/lib/api/server-proxy-http.ts`](../../../apps/web/src/lib/api/server-proxy-http.ts). If the file is missing, STOP — the step 2 branch (`feat/phase3-http-transport` or its merged form) hasn't landed yet.
2. The method exists on `inprocessImpl` in [`apps/web/src/lib/api/server-proxy-inprocess.ts`](../../../apps/web/src/lib/api/server-proxy-inprocess.ts). If it doesn't, STOP — `serverProxy`'s surface is the contract; HTTP can only port what's already there.
3. The method is a **read** (GET-style). If the original service method mutates state, this skill does not apply — mutation transport needs separate design (CSRF, idempotency keys, etc.).

If any prereq fails, explain what's missing and stop. Don't partially wire.

## Inputs

- **Method identifier**: `<namespace>.<methodName>` — e.g., `feeds.getCachedUserProfileData`, `users.getCachedUserByUid`. The user usually says this directly. If they say just a method name, find its namespace by grepping `server-proxy-inprocess.ts`.

## Step 1 — Resolve the method signature

Read `server-proxy-inprocess.ts` and find the line that defines the method. Capture:
- The parameter list (name + type of each arg).
- The return type: `Awaited<ReturnType<InprocessImpl['<ns>']['<method>']>>` — the method's annotated return type. Do NOT re-derive the type by hand; reuse the `Awaited<ReturnType<...>>` pattern the file already uses (see `ResolveHandleResult`, `UserProfileDataResult`). `getJson` infers its return type from the schema you pass, so this alias is primarily documentation — it should match the schema's `z.infer<>` output.

## Step 2 — Find the parity endpoint

Parity endpoints live under [`apps/web/src/app/api/v1/`](../../../apps/web/src/app/api/v1/). Use Glob with a pattern that matches the method's domain — e.g., for `feeds.getCachedUserProfileData`, try `apps/web/src/app/api/v1/users/**/profile/route.ts`. If no obvious match, grep `api/v1` for a route whose handler calls the same service method.

From the route handler, extract:
- **HTTP method** — must be `GET`. If `POST`/`PATCH`/`DELETE`, stop (mutation — out of scope).
- **Path template** — e.g., `/api/v1/users/[handle]/profile` → use `/api/v1/users/${encodeURIComponent(handle)}/profile` in the impl.
- **Query params** — if the handler reads from `req.nextUrl.searchParams`, append them as URL-encoded query string. Skip optional params not present in the inprocess method's call site.
- **Not-found behavior** — critical:
  - If the handler returns `NextResponse.json({ success: true, data: null }, { status: 200 })` on not-found → **no** `allowNull` option needed; the null flows through the happy path.
  - If the handler returns `NextResponse.json({ success: false, ... }, { status: 404 })` on not-found → **pass `{ allowNull: true }`** to `getJson<T>()` so 404 maps to `null` instead of throwing.
  - If the handler returns 404 with `{ success: false }` but the in-process method **throws** on not-found, do NOT use `allowNull` — the HTTP impl should throw too, for parity.

## Step 3 — Decide the `cache()` wrap

- Method name starts with `getCached*` → wrap the impl body in `cache(async (...) => ...)`. This gives per-render dedup via React's `cache()`.
- Otherwise → don't wrap. The plain async function is fine.

Cache key is the argument list — tests that share args across cases will share a cached Promise. When adding tests, use unique arguments per case.

## Step 4 — Add the impl entry

Edit `apps/web/src/lib/api/server-proxy-http.ts`:

1. Confirm (or add) a shared Zod schema for the return payload in `packages/shared/types/views.ts`. The inner `data` is runtime-validated via `schema.safeParse`, NOT cast — every ported method must supply a schema. Follow the pattern of `HandleResolutionSchema` / `UserProfileDataSchema` (export both `<Name>Schema` and `type <Name> = z.infer<typeof <Name>Schema>`).
2. Add a `type <Name>Result = Awaited<ReturnType<InprocessImpl['<ns>']['<method>']>>;` alias at the top (alongside existing aliases) — useful as inline documentation; `getJson` infers its return from the schema itself.
3. Add the method to `httpImpl.<ns>` (create the namespace key if new):
   ```ts
   <method>: cache(async (<param>: <type>): Promise<<Name>Result> => {
       return getJson(
           `/api/v1/.../${encodeURIComponent(<param>)}/...`,
           <Name>Schema.nullable(),        // `.nullable()` if the service can return null
           { allowNull: true },            // omit if endpoint returns 200 with null data
       );
   }),
   ```
4. If this is a new namespace, the partial-type check (`PartialHttpImpl`) allows it automatically.

Do NOT change `server-proxy.ts` (the router). It already includes a `pick()` line for every method — when the HTTP impl is defined, the router picks it up automatically via the `httpImpl.<ns>?.<method>` optional access.

## Step 5 — Add the test block

Edit `apps/web/src/lib/api/server-proxy-http.test.ts`. Add a new `describe('httpImpl.<ns>.<method>', ...)` block with these cases (model on the existing `getCachedHandleResolution` or `getCachedUserProfileData` blocks):

1. **Happy path** — 200 response with data, cookie forwarded, verify URL + headers + cache directive + return value.
2. **URL encoding** — call with a value containing spaces or special chars, verify `encodeURIComponent` is applied.
3. **404 maps to null** — ONLY if `allowNull: true`. Verify `res.status === 404` returns `null` without hitting the body.
4. **Non-ok response (500)** — verify it throws `/HTTP 500/`.
5. **Non-success body on 200** — verify it throws `/non-success body/`.
6. **Localhost → http://** — verify dev protocol detection.
7. **No cookie** — verify the `cookie` header is omitted when the request has no cookie.

Use a unique handle/arg per case so the `cache()` mock doesn't conflate them.

## Step 6 — Verify

Run these, in this order, from `apps/web/`:

1. `npx tsc --noEmit` — must be clean apart from pre-existing errors. If new errors reference your changes, fix before proceeding.
2. `npx vitest run src/lib/api/server-proxy-http.test.ts` — must pass all new cases + existing.

If both pass, the code-level work is done.

## Step 7 — Suggest preview verification to the user

Do NOT run preview verification yourself unless the user asks. Suggest it: "To verify end-to-end, set `SERVER_PROXY_TRANSPORT=http` in `.claude/launch.json`'s env block, restart the dev server, and hit the RSC page that uses this method. The stack trace should include `server-proxy-http.ts:<line>` in error output or timing logs."

Identify which RSC page uses the method by grepping `apps/web/src/app` for `serverProxy.<ns>.<method>`.

## Output to the user

At the end, report:
- Which file(s) changed, with line counts.
- Whether typecheck + tests pass.
- The suggested preview URL for manual verification.
- Any caveats encountered (missing parity endpoint, unexpected 404 semantics, etc.).

## Common gotchas

- **Test fixtures must satisfy every record-level constraint.** Runtime Zod validation catches minimal-but-invalid fixtures non-obviously — a `{title: 'Hi'}` that fails `title.min(3)` surfaces as an "invalid data" throw at test time, not as a clear "schema rejected your fixture" error. Before writing a test, skim the record schema for `.min()` / `.max()` / `.regex()` / `.url()` constraints and populate the fixture accordingly. Known ones: `PromptRecordSchema`: `title.min(3)`, required `audioUrl` (URL or `''`), required `createdAt`. `OrganizationRecordSchema`: `name.min(3).max(50)`, `slug` matching `^[a-z0-9-]+$` length 3–30, required `ownerId`, required `createdAt`. If a fixture needs to be reused across many cases, build it via a helper that takes overrides — and **destructure `record` out of the overrides first** so a top-level spread doesn't clobber the merged-defaults record.
- **Query-param methods: use a `withQuery(path, params)` helper.** For methods like `getPromptsForUser(userId, limit, cursor, publicOnly)`, map args to a query string via a helper that skips `undefined` values (see the local `withQuery` in `server-proxy-http.ts`). Don't hand-build the URL with template literals — forgotten `?` / `&` separators and accidentally-included `undefined`s are easy to miss.
- **Endpoint-derived params override caller args.** Some endpoints compute a value from auth that the service signature also accepts as an argument (e.g. `publicOnly` on `/users/{handle}/prompts` is derived from `!isOwner`; `currentUserId` on `getOrganizationBySlug` comes from the session cookie; `/users/me/organizations` derives the user from session). When this happens, prefix the arg with `_` in the impl signature to document it's intentionally ignored, and add a test asserting the URL does NOT carry the arg's value. This is a correctness improvement (endpoint is authoritative for visibility) but it IS a behavioral change from the in-process impl — call it out in the commit message.
- **The envelope may include extra top-level fields** (e.g., `nextCursor` on list endpoints). Zod's object default is "strip", so unknown fields are dropped silently during envelope validation. That matches the in-process contract (caller gets just the array), but also means pagination cursors returned by the endpoint are lost. If a caller later needs the cursor, the serverProxy signature + the schema both need widening; add a test asserting `nextCursor` is ignored today so the choice is explicit.
- **Base URL comes from `APP_CONFIG.BASE_URL`, never from request headers.** `getJson` deliberately ignores `Host` / `X-Forwarded-Host` on the incoming request — those are attacker-controllable and would enable SSRF / Host Header Injection that exfiltrates the forwarded session cookie. Do NOT "fix" this by reading headers; change the config env var (`NEXT_PUBLIC_BASE_URL`) instead.
- **Envelope AND `data` are Zod-validated.** `getJson` validates `{ success, data, error }` and then `safeParse`s the inner `data` with the caller-supplied schema. Per CLAUDE.md § Validation, every ported method MUST pass a schema — no `as T` casts. If a shared schema doesn't exist yet for your method's return type, add one in `packages/shared/types/` before wiring the HTTP impl. A 200 response with `success: true` but a shape mismatch throws `/invalid data/`.
- **Cookie forwarding is automatic.** `getJson` reads `headers().get('cookie')` and forwards it — no per-method auth config needed.
- **React `cache()` memoizes rejected promises.** Two test cases using the same arg will both see the first case's thrown error. Always use unique args across tests that throw.
- **`getCached*` methods wrap `cache()` at the service layer in the original codebase.** Don't try to reuse that wrap in the HTTP impl — add a fresh `cache()` at the HTTP method level so HTTP-mode has its own per-render dedup.
- **Don't add a timeout to `fetch()`.** The outer RSC render will time out, and React's cache memoizes the rejection. Adding a timeout here would mask genuine slowness in staging bake.
- **Endpoint's response shape must be `{ success: true, data: T }`.** If an endpoint returns data at the top level (no wrapper), it's an older style — either update the endpoint to the wrapper style or special-case the impl (but prefer updating the endpoint for consistency).
- **Signature redesign when the service method takes pre-fetched domain objects.** If the inprocess signature looks like `(userId, prompt, recipient, options?)` — i.e., caller has to do a prompt lookup and derive the recipient before calling — don't try to forward the whole object over HTTP. Instead, move the orchestration (prompt lookup, recipient derivation) into the parity endpoint **and** into the inprocess shim so both transports agree. Collapse the serverProxy signature to just the identifiers needed to re-derive server-side: e.g. `(promptId, viewerUid, options?)`. The service function becomes a pure id-in / value-out function. Canonical example: `getRepliesForPrompt` in #317 — signature went from `(userId, prompt, recipient, options?)` to `(promptId, viewerUid, options?)`; orchestration lives in the route handler now. This is strictly a transport-parity prerequisite — don't skip it and hope HTTP can serialize the rich args, because `prompt` may be a hydrated view with nested denormalized fields that don't round-trip.
- **ID null-safety: prefer `record.*` over hydrated projection fields for IDs.** Hydration can degrade — if a lookup fails or a record is missing, the hydration path may produce a partial view where `.author` is stubbed or missing. `record.authorId` (and other `record.*` id fields) come straight from the Firestore document and are always present. Use `prompt.record.authorId`, NOT `prompt.author.id`, in endpoint handlers and inprocess shims. Caught by gemini review on #317. Rule of thumb: if the code reads an id off a hydrated object, rewrite it to read the corresponding `record.*` field.
