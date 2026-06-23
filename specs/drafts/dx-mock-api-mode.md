# Specification: Frontend-Only Mock API Mode

Status: Proposed (2026-06-20). Designed for high-velocity frontend development.

---

## 1. Problem & Context

Currently, a developer working on the `apps/web` Next.js frontend must spin up the entire application stack:
- Firebase emulators (requiring a local JVM/Java)
- Hono `core-api` backend server
- Database seed scripts
- Sign-in via `curl` to the `dev-login` route

This creates substantial setup friction for frontend-only contributors, blocks development when ports are blocked or emulators fail, and introduces significant cognitive load about database schemas and endpoints.

---

## 2. Proposed Changes

We will introduce a **Mock API Mode** controlled by an environment variable: `VOXPOP_USE_MOCK_API=true`. 
When enabled, the Next.js application will completely bypass Hono and Firebase backend calls, resolving all data-fetching and auth actions in-memory using static mockup data.

```
+------------------+     isMock=true     +----------------------------+
|  RSC Components  |-------------------->| server-proxy-mock.ts       | (In-memory mock data)
|  & Client Hooks  |                     +----------------------------+
+------------------+
         |               isMock=false    +----------------------------+
         +------------------------------>| server-proxy-http.ts       | (HTTP requests to Hono)
                                         +----------------------------+
```

### A. Implement the `mockImpl` (`apps/web/src/lib/api/server-proxy-mock.ts`)

Create a mock implementation that satisfies the `InprocessImpl` contract in `server-proxy-types.ts`:

```typescript
import type { InprocessImpl } from './server-proxy-types';
import type { PromptView, ReplyView, UserProfileData } from 'shared/types/views';

const MOCK_USER: UserProfileData = {
    uid: 'mock-user-123',
    handle: 'mockcreator',
    displayName: 'Mock Creator',
    bio: 'Building voice tools in offline mode.',
    avatarUrl: null,
    createdAt: new Date().toISOString(),
};

const MOCK_PROMPTS: PromptView[] = [
    {
        id: 'prompt-1',
        title: 'Tell me your most embarrassing coding story',
        slug: 'embarrassing-coding-story',
        status: 'active',
        ownerId: MOCK_USER.uid,
        replyCount: 3,
        createdAt: new Date().toISOString(),
    }
];

export const mockImpl: InprocessImpl = {
    prompts: {
        getPromptsForUser: async () => MOCK_PROMPTS,
        getPromptsForOrgContext: async () => MOCK_PROMPTS,
        getPromptData: async (id) => MOCK_PROMPTS.find(p => p.id === id) || null,
        getCachedPromptData: async (id) => MOCK_PROMPTS.find(p => p.id === id) || null,
    },
    replies: {
        getRepliesForPrompt: async () => [],
        getFeed: async () => ({ items: [], nextCursor: null }),
        getById: async () => null,
    },
    feeds: {
        getPeopleList: async () => [],
        getCachedUserProfileData: async () => MOCK_USER,
        getCachedHandleResolution: async () => ({ uid: MOCK_USER.uid, handle: MOCK_USER.handle }),
        getCachedOrgProfileData: async () => null,
    },
    users: {
        getCachedUserByUid: async () => MOCK_USER,
        getCachedUserData: async () => MOCK_USER,
        getUserDataByUid: async () => MOCK_USER,
        getAllPublicHandles: async () => [MOCK_USER.handle],
    },
    organizations: {
        getUserOrganizations: async () => [],
    }
};
```

### B. Toggle inside `apps/web/src/lib/api/server-proxy.ts`

Conditionally export `mockImpl` or the real Hono-bound `httpImpl`:

```typescript
import 'server-only';
import type { InprocessImpl } from './server-proxy-types';
import { httpImpl } from './server-proxy-http';
import { mockImpl } from './server-proxy-mock'; // NEW mock file

const useMock = process.env.VOXPOP_USE_MOCK_API === 'true';

export const serverProxy: InprocessImpl = useMock ? mockImpl : httpImpl;
```

### C. Implement the `MockAuthAdapter` (`apps/web/src/lib/auth/mock-adapter.ts`)

Create a mock implementation of `AuthPort` that automatically transitions to a settled, logged-in state:

```typescript
import { ok, type AuthPort, type AuthState, type Result } from '@vox-pop/core/ports/auth-port';

const MOCK_STATE: AuthState = {
    status: 'signed-in',
    uid: 'mock-user-123',
    phoneNumber: '+15551234567',
    displayName: 'Mock Creator',
    handle: 'mockcreator'
};

export class MockAuthAdapter implements AuthPort {
    static readonly INSTANCE = new MockAuthAdapter();

    subscribe(callback: (state: AuthState) => void): () => void {
        callback(MOCK_STATE);
        return () => {};
    }

    getState(): AuthState {
        return MOCK_STATE;
    }

    whenReady(): Promise<Result<AuthState, any>> {
        return Promise.resolve(ok(MOCK_STATE));
    }

    getToken(): Promise<Result<string, any>> {
        return Promise.resolve(ok('mock-auth-token-123'));
    }

    // Stub other auth methods to no-ops
    async signIn() { return ok({ providerId: 'mock' } as any); }
    async confirmSignIn() { return ok(undefined); }
    async signOut() { return ok(undefined); }
    // ...
}
```

Inject this adapter via `<AuthAdapterScope>` inside `apps/web/src/components/auth/auth-adapter-scope.tsx` if `process.env.NEXT_PUBLIC_USE_MOCK_API === 'true'`.

---

## 3. Benefits

- **Zero Prerequisites**: Developers don't need Java, Docker, or Firebase CLI configurations.
- **Fast Startup**: Booting is just `npm run dev`, completing in less than a second.
- **Offline Capable**: Work from planes, trains, or weak connections without needing to query online endpoints.

---

## 4. Verification Plan

1. Launch only the Next.js dev server:
   ```bash
   VOXPOP_USE_MOCK_API=true NEXT_PUBLIC_USE_MOCK_API=true npm run dev
   ```
2. Navigate to `http://localhost:3000/dashboard`.
3. Verify the page renders successfully and shows pre-seeded mock prompts.
4. Verify the user is automatically logged in as `Mock Creator` without needing to complete an OTP challenge.
