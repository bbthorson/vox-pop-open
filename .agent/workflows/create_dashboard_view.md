---
description: Scaffolding a Server Component Dashboard View with React Query Hydration
---

# Workflow: Create a Dashboard View

Use this workflow to scaffold authenticated, server-rendered views in the Next.js `(dashboard)` route group.

## The Architecture
Next.js Server Components are incredibly fast, but we also rely on **React Query** for client-side caching, polling, and mutations. To achieve both, we use the **HydrationBoundary** pattern: The server fetches the initial data, dehydrates the cache to JSON, and sends it to the client. The client component boots up with a full cache—no loading spinners!

## Critical Rules
1. **Server Components MUST NOT import from `src/services/*`** — use `serverProxy` from `@/lib/api/server-proxy`. This future-proofs for decoupled architecture and is enforced by ESLint (`no-restricted-imports`) on `page.tsx`, `layout.tsx`, `opengraph-image.tsx`, etc. See `specs/decoupling-migration.md`.
2. **Server Components MUST NOT import `firebase-admin` or `@/lib/firebase/admin`** — use `verifySessionCookie` from `@/lib/auth/session-verifier` for session verification. Also enforced by ESLint.
3. **Auth happens at TWO levels** — the `(dashboard)/layout.tsx` verifies the session cookie and rejects invalid sessions. Page components extract the UID for data fetching.
4. **`searchParams` must be awaited** in Next.js 15+ App Router.

## serverProxy Cheat Sheet

The proxy mirrors service methods, organized by domain. Methods named `getCached*` use React's `cache()` for request-scoped deduplication — prefer those when the same data may be read more than once per request (e.g., `page.tsx` + `generateMetadata` + `opengraph-image.tsx`).

```
serverProxy.prompts
  .getPromptsForUser(userId)
  .getPromptsForOrgContext(orgId)
  .getPromptData(promptId)              // uncached
  .getCachedPromptData(promptId)        // cached — prefer in SC

serverProxy.replies
  .getRepliesForPrompt(userId, prompt, author)

serverProxy.feeds
  .getPeopleList(userId, orgId)
  .getUserProfileDataByUid(uid)
  .getCachedUserProfileData(handle)
  .getCachedHandleResolution(handle)
  .getCachedOrgProfileData(slug)

serverProxy.users
  .getCachedUserByUid(uid)
  .getCachedUserData(handle)
  .getUserDataByUid(uid)
  .getAllPublicHandles()

serverProxy.organizations
  .getUserOrganizations(userId)
  .getOrganization(orgId, currentUserId?)
  .getOrganizationBySlug(slug, currentUserId?)
  .getMembers(orgId)
```

If you need a method that isn't listed, add it to `server-proxy.ts` rather than importing the service directly.

## Step-by-Step

### 1. The Server Component (`page.tsx`)
Create the server component. It extracts the authenticated UID from the session cookie, invokes the proxy, and wraps the client boundary.

```typescript
import { cookies } from 'next/headers';
import { verifySessionCookie } from '@/lib/auth/session-verifier';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import { serverProxy } from '@/lib/api/server-proxy';
import { dehydrate, HydrationBoundary, QueryClient } from '@tanstack/react-query';
import { MyClientFeature } from './ClientFeature';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function DashboardFeaturePage(props: PageProps) {
    // Next.js 15: searchParams is a Promise
    const searchParams = await props.searchParams;

    // 1. Extract authenticated UID from session cookie
    // (Layout already verified the cookie is valid — we just need the UID)
    const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    const session = await verifySessionCookie(sessionCookie!);
    const currentUserId = session.uid;

    // 2. Fetch data via the server proxy
    const initialData = await serverProxy.prompts.getPromptsForUser(currentUserId);

    // 3. Pre-populate the React Query cache
    const queryClient = new QueryClient();
    queryClient.setQueryData(['prompts'], initialData);

    return (
        // 4. Wrap client component in the hydration boundary
        <HydrationBoundary state={dehydrate(queryClient)}>
            <MyClientFeature userId={currentUserId} initialPrompts={initialData} />
        </HydrationBoundary>
    );
}
```

### 2. The Client Component (`ClientFeature.tsx`)
Create the interactive client view. It uses standard `useQuery` hooks. Because the data was hydrated by the server, `isLoading` will instantly be false.

```typescript
'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';

interface MyClientFeatureProps {
    userId: string;
    initialPrompts: PromptView[];
}

export function MyClientFeature({ userId, initialPrompts }: MyClientFeatureProps) {
    // This query instantly resolves because of the HydrationBoundary
    const { data: prompts } = useQuery({
        queryKey: ['prompts'],
        queryFn: () => api.get('/prompts'),
    });

    return (
        <div className="flex flex-col gap-4">
            {/* Render data */}
        </div>
    );
}
```

### Summary of Rules
1. **Never import `services/*` into a Server Component.** Always use `serverProxy`.
2. **Never import `firebase-admin` or `@/lib/firebase/admin` into a Server Component.** Use `verifySessionCookie` from `@/lib/auth/session-verifier` instead.
3. **Auth is two-level:** Layout validates the session; pages extract the UID via `verifySessionCookie`.
4. **Never use `getAuthenticatedUid()`** in Server Components — that's for API Route Handlers (takes a `Request` parameter).
5. **Ensure the `queryKey`** in the Server Component exactly matches the `queryKey` in the Client Component.
6. **`await` searchParams** — Next.js 15 App Router passes them as a Promise.
7. Keep complex layout and interactivity inside the `'use client'` component; keep the server component simple and focused on fetching.
