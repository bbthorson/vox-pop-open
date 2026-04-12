---
description: Scaffolding a Next.js API route with protectedRoute wrapper for auth, CSRF, and rate limiting
---

# Workflow: Create an API Route

Use this workflow to scaffold a new Next.js App Router API route handler. Every authenticated route uses the `protectedRoute` wrapper which enforces auth → CSRF → rate-limit automatically. Do not use `withErrorHandler` directly for authenticated routes.

## Step 1: Determine the Route Shape

1. **HTTP method(s):** GET, POST, PATCH, or DELETE (one handler per method per file)
2. **Dynamic params:** Does the URL contain `[paramName]` segments?
3. **Auth required:** Almost always yes. Only public webhook endpoints and unauthenticated GETs skip auth.
4. **Org context needed:** Does the route need `currentOrg` from custom claims? If so, use `protectedRouteWithOrg`.
5. **Rate limit tier:** Pick from `RATE_LIMITS` presets (see Step 3).

## Step 2: Create the Route File

Route files live at `apps/web/src/app/api/v1/<resource>/route.ts` (or `[paramId]/route.ts` for nested resources).

### Boilerplate: GET Route (no params)

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const GET = protectedRoute(async (req: NextRequest, { uid }) => {
  // 1. Parse query params (if any)
  const paramValue = req.nextUrl.searchParams.get('paramName');

  // 2. Business logic (call service layer)
  const data = await someService.getData(uid);

  // 3. Response
  return NextResponse.json({ success: true, data });
}, { rateLimit: RATE_LIMITS.read });
```

### Boilerplate: POST/PATCH Route (with params and body validation)

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const RequestSchema = z.object({
  // Define fields with strict Zod types
});

export const POST = protectedRoute<{ resourceId: string }>(async (req, { uid, params }) => {
  // 1. Parse & validate body
  const body = await req.json();
  const validation = RequestSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json(
      { status: 'error', message: 'Invalid data', issues: validation.error.issues },
      { status: 400 },
    );
  }

  // 2. Business logic (call service layer)
  const result = await someService.create(uid, params.resourceId, validation.data);

  // 3. Response
  return NextResponse.json({ success: true, data: result });
}, { rateLimit: RATE_LIMITS.write });
```

### Boilerplate: DELETE Route

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const DELETE = protectedRoute<{ resourceId: string }>(async (_req, { uid, params }) => {
  await someService.delete(uid, params.resourceId);
  return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });
```

### Boilerplate: Org-Scoped Route (needs currentOrg)

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { protectedRouteWithOrg } from '@/lib/api/protectedRoute';
import { RATE_LIMITS } from '@/lib/api/rate-limit';

export const dynamic = 'force-dynamic';

export const POST = protectedRouteWithOrg(async (req, { auth, uid, params }) => {
  // auth.currentOrg is the active org (null = personal context)
  // auth.orgs is the full membership map
  const authorId = auth.currentOrg || uid;

  const body = await req.json();
  // ... business logic ...
  return NextResponse.json({ success: true });
}, { rateLimit: RATE_LIMITS.write });
```

## What `protectedRoute` Handles Automatically

The wrapper applies these in order — you do NOT need to add them manually:

1. **Error handling** — `withErrorHandler` catches and formats all errors
2. **CSRF protection** — `verifyOrigin()` blocks cross-origin mutations (auto-skips GET and Bearer requests)
3. **Authentication** — `getAuthenticatedUid()` verifies session/token, returns 401 if invalid
4. **Rate limiting** — applies the preset you pass, keyed by uid (or IP with `rateLimitByIp: true`)
5. **Param resolution** — `context.params` is awaited and passed as resolved `params` object

Your handler receives `{ uid, params }` (or `{ auth, uid, params }` for `protectedRouteWithOrg`) and only needs to handle business logic.

## Step 3: Choose the Correct Rate Limit Preset

| Preset | Limit | Window | Use For |
|--------|-------|--------|---------|
| `read` | 60/min | 60s | GET endpoints |
| `write` | 10/15min | 15min | POST/PATCH/DELETE |
| `auth` | 5/min | 60s | Login, session endpoints |
| `sensitive` | 5/hr | 1hr | Org creation, AI generation |
| `burst` | 20/min | 60s | Session management |
| `standard` | 10/min | 60s | RSS imports, moderate-frequency |
| `hourly` | 20/hr | 1hr | Infrequent operations |

Omit the `rateLimit` option to skip rate limiting entirely.

## Step 4: Zod Validation Rules

- **Always use `safeParse()`**, never `parse()`. The route handles validation errors explicitly with a 400 response.
- For schemas reused across routes or shared with the frontend, define them in `packages/shared/api-codecs.ts` and import as `import { SchemaName } from 'shared/api-codecs'`.
- For schemas used in one route only, define them inline at the top of the route file.
- GET routes validate query params manually (no Zod). POST/PATCH/DELETE validate JSON body with Zod.

## Step 5: Response Shape Conventions

```typescript
// Success (with data)
{ success: true, data: { ... } }

// Success (no data)
{ status: 'success' }

// Success (with count, e.g. bulk operations)
{ status: 'success', count: number }

// Error
{ status: 'error', message: string }

// Validation error
{ status: 'error', message: 'Invalid data', issues: ZodIssue[] }
```

## When NOT to Use `protectedRoute`

Use `withErrorHandler` directly (from `@/lib/api/withErrorHandler`) for:

- **Public unauthenticated routes** — webhook endpoints, public data GETs
- **Special auth routes** — dev-login, e2e-login, session management
- **Partially public routes** — routes that return data with or without auth (check auth manually)

```typescript
import { withErrorHandler } from '@/lib/api/withErrorHandler';

export const GET = withErrorHandler(async (req: NextRequest) => {
  // Public route — no auth required
  return NextResponse.json({ data: publicData });
});
```

## Critical Rules

1. **Never import `withErrorHandler`, `getAuthenticatedUid`, or `verifyOrigin` in routes that use `protectedRoute`** — the wrapper handles all of these.
2. **Business logic only in handlers** — the handler should start with validation or service calls, not auth boilerplate.
3. **Never call Firestore directly in routes** — always go through the service layer.
4. **Use the generic for typed params** — `protectedRoute<{ promptId: string }>` gives you `params.promptId` with type safety.
5. **`protectedRouteWithOrg` for org context** — only when you need `auth.currentOrg` or `auth.orgs`. Most routes just need `uid`.
