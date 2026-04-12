---
description: Scaffolding a Vitest test file for API routes, components, or services
---

# Workflow: Create a Test File

Use this workflow to scaffold a Vitest test for an API route handler, React component, or service class. Every test file in this codebase follows the same mock and assertion patterns. Do not deviate.

## Step 1: Determine the Test Type

| Type | File Location | What to Mock |
|------|--------------|-------------|
| **API Route** | Next to route file: `route.test.ts` | server-only, auth-helper, rate-limit, security, firebase/admin, services |
| **Component** | Next to component: `Component.test.tsx` | server-only, firebase/admin, firebase/client, next/navigation, layout components |
| **Service** | Next to service: `service.test.ts` | server-only, firebase/admin, dependent services |

## Step 2: Set Up Mocks (BEFORE Imports)

Vitest requires `vi.mock()` calls before importing the module under test. Always mock in this order.

### API Route Mocks

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// 1. Always mock server-only first
vi.mock('server-only', () => ({}));

// 2. Mock auth helper (protectedRoute calls this internally)
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));

// 3. Mock CSRF protection (protectedRoute calls verifyOrigin internally)
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn().mockReturnValue(null),
}));

// 4. Mock rate limiter (include all presets)
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: {
    write: { limit: 10, windowMs: 15 * 60 * 1000 },
    read: { limit: 60, windowMs: 60 * 1000 },
    auth: { limit: 5, windowMs: 60 * 1000 },
    hourly: { limit: 20, windowMs: 60 * 60 * 1000 },
    sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
    burst: { limit: 20, windowMs: 60 * 1000 },
    standard: { limit: 10, windowMs: 60 * 1000 },
  },
}));

// 5. Mock Firebase Admin (shape depends on what the route uses)
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

// 6. Mock services the route calls
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptData: vi.fn(),
  },
}));

// NOW import the handler
import { GET, POST } from './route';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { rateLimit } from '@/lib/api/rate-limit';
```

### Component Mocks

```typescript
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// 1. Mock server-only
vi.mock('server-only', () => ({}));

// 2. Mock Firebase Admin
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

// 3. Mock Firebase Client (comprehensive — prevents analytics/auth init errors)
vi.mock('@/lib/firebase/client', () => ({
  app: {},
  auth: { onAuthStateChanged: vi.fn(() => () => {}) },
  db: {},
  storage: {},
  functions: {},
  messaging: undefined,
  analytics: undefined,
  onIdTokenChanged: vi.fn(() => () => {}),
  httpsCallable: vi.fn(),
  doc: vi.fn(),
  updateDoc: vi.fn(),
  arrayUnion: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  RecaptchaVerifier: vi.fn(),
  linkWithCredential: vi.fn(),
  PhoneAuthProvider: vi.fn(),
  signInWithCustomToken: vi.fn(),
  sendSignInLinkToEmail: vi.fn(),
  isSignInWithEmailLink: vi.fn(),
  signInWithEmailLink: vi.fn(),
}));

// 4. Mock Next.js navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// 5. Mock layout components to isolate rendering
vi.mock('@/components/layout/ThreePaneLayout', () => ({
  ThreePaneLayout: ({ leftPane, middlePane, rightPane }: {
    leftPane: React.ReactNode;
    middlePane: React.ReactNode;
    rightPane: React.ReactNode;
  }) => (
    <div data-testid="mock-three-pane">
      <div data-testid="left-slot">{leftPane}</div>
      <div data-testid="middle-slot">{middlePane}</div>
      <div data-testid="right-slot">{rightPane}</div>
    </div>
  ),
}));

// NOW import the component
import { MyComponent } from './MyComponent';
import React from 'react';
```

### Service Mocks

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
}));

vi.mock('./hydration', () => ({
  hydrationService: {
    hydratePrompt: vi.fn(),
  },
}));

vi.mock('@/services/users', () => ({
  userService: {
    getUserDataByUid: vi.fn(),
  },
}));

// NOW import the service
import { MyService } from './my-service';
```

## Step 3: Write the Test Suite

### API Route Test Structure

Every API route test MUST include these cases at minimum:

```typescript
describe('POST /api/v1/resource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: rate limit passes
    vi.mocked(rateLimit).mockResolvedValue(null);
  });

  // REQUIRED: Auth rejection
  it('returns 401 if unauthorized', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

    const req = new NextRequest('http://localhost/api/v1/resource', {
      method: 'POST',
    });
    const res = await POST(req, { params: Promise.resolve({}) });

    expect(res.status).toBe(401);
  });

  // REQUIRED: Validation rejection (for POST/PATCH with body)
  it('returns 400 if validation fails', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');

    const req = new NextRequest('http://localhost/api/v1/resource', {
      method: 'POST',
      body: JSON.stringify({ invalidField: true }),
    });
    const res = await POST(req, { params: Promise.resolve({}) });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.issues).toBeDefined();
  });

  // REQUIRED: Happy path
  it('succeeds with valid input', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
    // Set up service mock return values
    vi.mocked(someService.create).mockResolvedValue({ id: 'new-id' });

    const req = new NextRequest('http://localhost/api/v1/resource', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Valid Name' }),
    });
    const res = await POST(req, { params: Promise.resolve({}) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
  });

  // RECOMMENDED: Rate limit rejection
  it('returns 429 if rate limited', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
    vi.mocked(rateLimit).mockResolvedValue(
      NextResponse.json({ status: 'error', message: 'Too many requests' }, { status: 429 }),
    );

    const req = new NextRequest('http://localhost/api/v1/resource', {
      method: 'POST',
    });
    const res = await POST(req, { params: Promise.resolve({}) });

    expect(res.status).toBe(429);
  });
});
```

### Component Test Structure

```typescript
describe('MyComponent', () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const mockProps = {
    // Define default props
  };

  it('renders the expected structure', () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MyComponent {...mockProps} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('expected-element')).toBeDefined();
  });

  it('renders empty state when no data', () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MyComponent {...mockProps} data={null} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/no data/i)).toBeDefined();
  });
});
```

**Alternative: Wrapper pattern** (when many tests need the same providers):

```typescript
function Wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}

// Usage:
render(<MyComponent {...mockProps} />, { wrapper: Wrapper });
```

## Step 4: NextRequest Construction Reference

```typescript
// Simple GET
new NextRequest('http://localhost/api/v1/resource');

// GET with query params
new NextRequest('http://localhost/api/v1/resource?filter=active');

// POST with JSON body
new NextRequest('http://localhost/api/v1/resource', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ field: 'value' }),
});

// With auth header
new NextRequest('http://localhost/api/v1/resource', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer valid-token',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ field: 'value' }),
});

// Dynamic route params (Next.js 15 — params is a Promise)
await POST(req, { params: Promise.resolve({ resourceId: 'abc123' }) });
```

## Step 5: Firestore Mock Patterns

### Single document read

```typescript
const mockDocGet = vi.fn();
const mockDoc = vi.fn(() => ({ get: mockDocGet }));
const mockDb = { collection: vi.fn(() => ({ doc: mockDoc })) };

// In test:
mockDocGet.mockResolvedValue({
  exists: true,
  data: () => ({ field: 'value' }),
});
```

### Collection query

```typescript
const mockGet = vi.fn();
const mockWhere = vi.fn().mockReturnValue({ get: mockGet });
const mockDb = { collection: vi.fn(() => ({ where: mockWhere })) };

// In test:
mockGet.mockResolvedValue({
  empty: false,
  docs: [{ ref: 'ref1', data: () => ({ field: 'value' }) }],
});
```

### Batch writes

```typescript
const mockBatchUpdate = vi.fn();
const mockBatchCommit = vi.fn();
const mockDb = {
  batch: () => ({ update: mockBatchUpdate, commit: mockBatchCommit }),
};
```

## Critical Rules

1. **Mocks before imports.** `vi.mock()` calls are hoisted by Vitest but the module under test must be imported after mocks are declared.
2. **Always `vi.clearAllMocks()` in `beforeEach`.** Prevents test pollution.
3. **Rate limit mock returns `null` for "allowed".** Return a `NextResponse` with status 429 for "blocked".
4. **Always mock `@/lib/api/security`** with `verifyOrigin: vi.fn().mockReturnValue(null)`. Routes using `protectedRoute` call `verifyOrigin` internally — without this mock, POST tests fail with 403 (missing Origin header).
5. **Do NOT mock `withErrorHandler` or `protectedRoute` as passthrough.** Let the real `protectedRoute` wrapper run with mocked dependencies (auth-helper, security, rate-limit). This tests the full auth chain.
6. **Use `vi.mocked()` for type-safe mock setup.** e.g., `vi.mocked(getAuthenticatedUid).mockResolvedValue('uid')`.
7. **Component tests always wrap in `QueryClientProvider`** with `retry: false`.
8. **The Firebase client mock must be comprehensive** — analytics eagerly initializes at import time and will throw without the full mock shape.
