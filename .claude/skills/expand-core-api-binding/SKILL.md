---
name: expand-core-api-binding
description: Fill in one or more stubbed methods in an `apps/core-api/src/adapters/outbound/firebase/*-dependencies.ts` binding without porting a new route. Use when the user asks to "add <method> to <binding>", "wire up <method> in core-api", or otherwise wants to backfill methods in an existing binding (e.g., in preparation for a future endpoint, or to resolve a stub-throwing runtime error in tests). For adding methods AS PART OF porting a new endpoint, use `port-route-to-core-api` — this skill is the narrower sub-task.
---

# Expand a core-api dependency binding

Each `apps/core-api/src/adapters/outbound/firebase/*-dependencies.ts` file implements a `*Dependencies` interface from `packages/core`. In PR #339 and onward, bindings landed with only the methods needed by the endpoints of that PR — every other method is a stub that throws `[core-api <binding>] <method> is not yet ported`. This skill fills in more methods, mechanically.

## When to invoke

- A test is failing with `not yet ported` because a method the test exercises wasn't implemented.
- The user wants to backfill methods for a future endpoint port (rare — usually better to wait for the endpoint PR).
- A refactor or spec change requires a method's behavior to change.

Do NOT invoke this skill to ADD a new method to a `*-dependencies.ts` interface — that's a change to `packages/core` and requires its own design pass. This skill only implements methods that already exist in the interface as stubs.

## Prerequisites

1. The binding file exists at `apps/core-api/src/adapters/outbound/firebase/<name>-dependencies.ts`.
2. The method is declared in the `packages/core/services/<name>-dependencies.ts` interface.
3. The apps/web counterpart (`apps/web/src/services/<name>-dependencies.ts`) has a Firebase implementation to mirror.

## Inputs

- **Binding name**: e.g., `users`, `prompts`, `organizations`, `hydration`, `replies`, `storage`.
- **Method list**: one or more methods to implement. If the user says "wire all the methods", read the interface file and list every method marked `notYetPorted` in the binding.

## Step 1 — Read the interface and the apps/web binding

- Open `packages/core/services/<name>-dependencies.ts` for the method signature.
- Open `apps/web/src/services/<name>-dependencies.ts` for the Firebase-wired implementation.
- For each method to port: capture the apps/web implementation body verbatim.

## Step 2 — Port each method

For each method, in the core-api binding:

1. **Replace the stub** that throws `notYetPorted(<method>)` with the apps/web body.
2. **Adjust imports** — common substitutions:
   - `import 'server-only';` → remove (not a Next runtime).
   - `import { getAdminDb } from '@/lib/firebase/admin';` → `import { getAdminDb } from '../lib/firebase-admin.js';` (note the `.js` extension is optional under `moduleResolution: Bundler` but harmless).
   - `import logger from '@/lib/logger';` → `import { logger } from '../lib/logger.js';` (named import; core-api's logger is pino).
3. **Adjust log call sites** — apps/web uses Winston: `logger.error('message', { meta })`. Core-api uses pino: `logger.error({ meta }, 'message')`. The second form is pino's idiomatic "structured first, message second" pattern.
4. **Preserve stubs for methods you're NOT porting.** Don't accidentally remove a stub; the `notYetPorted` signal is a deliberate feature.

## Step 3 — Check for schema parse patterns

When the method reads a Firestore doc and parses via a Zod schema, ensure `id: doc.id` is merged into the parse input even if apps/web's code doesn't do it:

```typescript
// Wrong — relies on the id being embedded in doc.data()
return SchemaName.parse(doc.data());

// Right — robust to legacy docs
return SchemaName.parse({ id: doc.id, ...doc.data() });
```

Apps/web has several bindings that use the brittle pattern; core-api should adopt the robust pattern consistently. See the Gemini review on PR #340 for the trigger.

## Step 4 — Check for empty-string guards

For methods that use a parameter as a Firestore doc key (`.doc(<param>)`), add an explicit guard even if TypeScript says `string`:

```typescript
async getMemberRole(orgId: string, userId: string) {
    if (!userId || !userId.trim()) return null;  // or throw, depending on semantics
    const doc = await membersCollection(orgId).doc(userId).get();
    ...
}
```

Firestore's `.doc('')` builds an invalid reference and throws at call time, not a domain-meaningful error. The explicit guard prevents a subtle 500 downstream.

## Step 5 — If a new service is being wired (first method in a new binding)

If this is the first real implementation in a previously-all-stubs binding, the binding might not yet be constructed as a singleton in `core-services-firebase.ts`. Check:

- Is there a `const <name>Service = new <Name>Service(firebase<Name>Dependencies, firebaseCoreServices);` at the bottom of `core-services-firebase.ts`?
- Are the service's methods wired into `firebaseCoreServices.<key>`?

If not, wire the service now. Use arrow-function delegation in the aggregate to avoid module-load cycles. See `port-route-to-core-api` step 4 for the full pattern.

## Step 6 — Verify

```bash
npm run typecheck -w @vox-pop/core-api
npm run build -w @vox-pop/core-api
npm run lint -w @vox-pop/core-api
npm run test -w @vox-pop/core-api -- --run
```

All four must be clean. If any test now fails because the stub was previously throwing and the test expected the throw, update the test.

## Step 7 — If this skill was invoked in service of a route PR

Return to the parent `port-route-to-core-api` flow — this skill is a subroutine of the port flow when methods need filling in.

## Step 8 — If this is a standalone binding expansion

Commit + push + PR as usual. Title convention: `chore(core-api): backfill <binding>.<method>`. Small PR, no separate draft needed unless you want to stage it.

Run `/code-review` after push to review the diff (add `--comment` to post inline PR comments). (The old Gemini Code Assist bot was removed 2026-07-17.)

## Common gotchas

- **Don't port the whole apps/web binding at once.** It's tempting to "just copy it all in." But every method is a potential point of behavior divergence (auth semantics, schema strictness, logging format). Each method ported is a method that needs re-validation. Port only what's asked.
- **Logging format difference is load-bearing.** Winston's `logger.error('msg', meta)` and pino's `logger.error(meta, 'msg')` look similar but produce different JSON structures in Cloud Logging. Wrong order means the message lands under the wrong field and log-based alerts miss it. Double-check every call site.
- **Preserve comment blocks from apps/web.** The comments in apps/web bindings often document non-obvious behavior (why a specific query is `.limit(1)`, why a specific field is intentionally omitted from the batch path, etc.). Don't drop these when you port.
- **DataLoader wrappers in `hydration-dependencies.ts` DO NOT port.** Apps/web uses DataLoader inside React's `cache()` for RSC per-render batching. Core-api is per-request atomic with no render lifecycle — a naive single-read implementation is correct. If an endpoint surfaces an N+1 (many `loadUser` calls in one request), reintroduce request-scoped batching via Hono context storage; don't copy the DataLoader + cache pattern verbatim.
- **Batch methods: FIRESTORE_GETALL_LIMIT chunking is load-bearing.** Firestore's `db.getAll()` caps at 1000 document refs per call. Methods like `getProfilesByIds`, `getPromptRecordsByIds` must chunk at this limit. Apps/web's implementation does this; preserve the chunking loop verbatim.
- **Don't implement methods that aren't stubbed.** If a method exists in the apps/web binding but doesn't appear in the core-api binding (because it's not in the interface — e.g., it's a local helper function), it shouldn't be ported as a binding method. It's a helper; port it as a helper if needed, not as an interface method.
