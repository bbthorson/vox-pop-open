---
description: Scaffolding a React Query hook with proper caching, mutations, and optimistic updates
---

# Workflow: Create a React Query Hook

Use this workflow to scaffold a new React Query hook for data fetching or mutations. Every hook in this codebase follows the same patterns for stale times, query keys, API calls, and cache management. Do not deviate.

## Step 1: Determine the Hook Type

| Type | When to Use | React Query Primitive |
|------|------------|----------------------|
| **Simple query** | Fetch a single resource or list | `useQuery` |
| **Paginated query** | Fetch with cursor-based pagination | `useInfiniteQuery` |
| **Search query** | Fetch with debounced user input | `useQuery` + `useDebounce` |
| **Mutation** | Create, update, or delete a resource | `useMutation` |
| **Mutation + optimistic** | Mutation with instant UI feedback | `useMutation` with `onMutate` |

## Step 2: Hook File Structure

Hooks live at `apps/web/src/hooks/use-<name>.ts`. Follow this structure:

```typescript
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { TIMING } from '@/config/timing';
```

### Boilerplate: Simple Query

```typescript
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { TIMING } from '@/config/timing';

interface ResourceView {
  // Define the response shape
}

// Private fetcher — not exported
async function fetchResource(id: string): Promise<ResourceView> {
  return api.get<ResourceView>(`/resources/${id}`);
}

export function useResource(id: string | null) {
  return useQuery({
    queryKey: ['resource', id],
    queryFn: () => fetchResource(id!),
    enabled: !!id,
    staleTime: TIMING.STALE_TIME.DEFAULT,
  });
}
```

### Boilerplate: Paginated Query (useInfiniteQuery)

```typescript
import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api } from '@/lib/api/client';
import { TIMING } from '@/config/timing';

interface ResourcePage {
  data: ResourceView[];
  nextCursor: string | undefined;
}

async function fetchResources({
  pageParam,
  query,
}: {
  pageParam: string | undefined;
  query: string;
}): Promise<ResourcePage> {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (pageParam) params.set('cursor', pageParam);
  return api.get<ResourcePage>(`/resources?${params}`);
}

export function useResources(searchQuery: string) {
  const result = useInfiniteQuery({
    queryKey: ['resources', searchQuery],
    queryFn: ({ pageParam }) => fetchResources({ pageParam, query: searchQuery }),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined as string | undefined,
    staleTime: TIMING.STALE_TIME.DEFAULT,
    refetchOnMount: false,
  });

  // Flatten pages into a single array
  const allItems = useMemo(() => {
    return result.data?.pages.flatMap((page) => page.data) || [];
  }, [result.data]);

  return { ...result, allItems };
}
```

### Boilerplate: Search Query (with debounce)

```typescript
import { useQuery } from '@tanstack/react-query';
import { useState, useMemo } from 'react';
import { api } from '@/lib/api/client';
import { TIMING } from '@/config/timing';
import { useDebounce } from '@/hooks/use-debounce';

interface SearchResponse {
  results: ResourceView[];
  total: number;
}

export function useResourceSearch(filters: { promptId?: string }) {
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedQuery = useDebounce(searchQuery, TIMING.SEARCH_DEBOUNCE);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedQuery) params.set('q', debouncedQuery);
    if (filters.promptId) params.set('promptId', filters.promptId);
    return params.toString();
  }, [debouncedQuery, filters]);

  const query = useQuery({
    queryKey: ['resource-search', debouncedQuery, filters],
    queryFn: () => api.get<SearchResponse>(`/resources/search?${queryParams}`),
    enabled: debouncedQuery.length >= 2,
    staleTime: TIMING.STALE_TIME.SEARCH,
  });

  return { ...query, searchQuery, setSearchQuery };
}
```

### Boilerplate: Simple Mutation

```typescript
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { toast } from 'sonner';

export function useCreateResource() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: CreateResourceInput) => {
      return api.post<ResourceView>('/resources', data);
    },
    onSuccess: () => {
      toast.success('Resource created');
      // Broad invalidation — catches all queries starting with 'resources'
      queryClient.invalidateQueries({ queryKey: ['resources'] });
    },
    onError: () => {
      toast.error('Failed to create resource');
    },
  });
}
```

### Boilerplate: Mutation with Optimistic Update

```typescript
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { toast } from 'sonner';

export function useUpdateResourceStatus(activeResourceId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ resourceId, status }: { resourceId: string; status: string }) => {
      await api.patch(`/resources/${resourceId}/status`, { status });
      return { resourceId, status };
    },

    // Step 1: Cancel in-flight queries to prevent race conditions
    onMutate: async ({ resourceId, status }) => {
      await queryClient.cancelQueries({ queryKey: ['resources', activeResourceId] });

      // Step 2: Snapshot for rollback
      const previous = queryClient.getQueryData<ResourceView[]>(['resources', activeResourceId]);

      // Step 3: Optimistically update the cache
      if (previous) {
        queryClient.setQueryData<ResourceView[]>(
          ['resources', activeResourceId],
          previous.map((r) =>
            r.record.id === resourceId
              ? { ...r, record: { ...r.record, status } }
              : r,
          ),
        );
      }

      // Step 4: Return context for rollback
      return { previous };
    },

    // Rollback on error
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['resources', activeResourceId], context.previous);
      }
      toast.error('Failed to update status');
    },

    onSuccess: (_data, { status }) => {
      toast.success(`Resource ${status}`);
    },

    // Always revalidate from server after mutation settles
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['resources'] });
    },
  });
}
```

## Step 3: Choose the Correct Stale Time

Import from `@/config/timing` — never hardcode durations.

| Constant | Value | Use For |
|----------|-------|---------|
| `TIMING.STALE_TIME.DEFAULT` | 60s | Most queries |
| `TIMING.STALE_TIME.PEOPLE` | 60s | People/user profile queries |
| `TIMING.STALE_TIME.PEOPLE_LIST` | 5min | People list (changes rarely) |
| `TIMING.STALE_TIME.PERSON_REPLIES` | 2min | Replies scoped to a person |
| `TIMING.STALE_TIME.CRM_NOTES` | 60s | CRM notes |
| `TIMING.STALE_TIME.REPLIES_PREFETCH` | 30s | Server-prefetched reply data |
| `TIMING.STALE_TIME.SEARCH` | 30s | Search results |

## Step 4: Query Key Conventions

Keys are flat string arrays. Include every factor that affects the query result.

```typescript
// Single resource
['resource', resourceId]

// Filtered list
['resources', searchQuery]

// Nested resource with filters
['replies', promptId, showArchived]

// Search
['resource-search', debouncedQuery, filters]
```

**Invalidation:** Use partial keys to invalidate broadly. `queryKey: ['resources']` invalidates `['resources']`, `['resources', 'abc']`, `['resources', query]`, etc.

## Step 5: API Client Usage

Import from `@/lib/api/client`. The client handles auth headers and base URL automatically.

```typescript
api.get<T>(path)              // GET /api/v1/{path}
api.post<T>(path, body)       // POST with JSON
api.patch<T>(path, body)      // PATCH with JSON
api.delete<T>(path)           // DELETE
api.raw(path, init)           // Raw fetch (FormData, custom headers)
```

Errors throw `ApiError` with a `.status` property. React Query catches these automatically.

## Step 6: Dependent and Conditional Queries

Use the `enabled` flag — never conditionally call hooks.

```typescript
// Dependent: only fetch when parent ID exists
const { data: replies } = useQuery({
  queryKey: ['replies', promptId],
  queryFn: () => fetchReplies(promptId!),
  enabled: !!promptId,
});

// Dependent: only fetch when item isn't already in cache
const { data: singleItem } = useQuery({
  queryKey: ['resource', id],
  queryFn: () => fetchResource(id!),
  enabled: !!id && !allItems.find((item) => item.id === id),
});
```

## Critical Rules

1. **Always use `TIMING.STALE_TIME.*` constants.** Never hardcode `staleTime` values.
2. **Keep fetcher functions private.** Define them at the top of the file, don't export.
3. **Flatten infinite query pages with `useMemo`.** The `pages` array is awkward to consume directly.
4. **Debounce search inputs** with `TIMING.SEARCH_DEBOUNCE` (300ms) before including in query keys.
5. **Broad invalidation on mutations.** `queryKey: ['resources']` invalidates all resource queries — don't try to be surgical.
6. **Optimistic updates follow the 4-step pattern:** cancel → snapshot → update → return context.
7. **`onSettled` always invalidates.** Even after optimistic success, revalidate from the server.
8. **Use `toast` from `sonner` for user feedback.** Success and error toasts on every mutation.
9. **Query defaults are set in `QueryProvider`.** You get `staleTime: 60s`, `gcTime: 5min`, `refetchOnWindowFocus: false` for free. Only override when needed.
