# Track Specification: Dashboard Layout & Performance Refactor

## 1. Overview
The user is experiencing significant performance issues and "layout thrashing" (full page reloads) when navigating within the `(dashboard)` routes. Specifically, navigating between main tabs (Prompts <-> People) and between list/detail views causes the entire application shell (Sidebar, Header) to unmount and remount. This creates a slow, disjointed user experience.

The goal of this track is to refactor the dashboard layout structure to ensure the application shell persists across route changes, eliminating the "full reload" feel. We will also implement more granular Suspense boundaries to improve perceived performance.

## 2. Functional Requirements

### 2.1 Persistent App Shell
- **Sidebar & Header Persistence:** The `AppSidebar` and `AppHeader` (and the container `Shell` component) MUST NOT unmount/remount when navigating between sibling routes inside `(dashboard)`.
- **Navigation Experience:** Clicking a link in the sidebar (e.g., "People") should instantly swap the main content area without reloading the sidebar or header.

### 2.2 Granular Loading States
- **Loading Skeleton:** Implement or refine `loading.tsx` and Suspense boundaries so that when navigating to a new route, the user sees the persistent shell *immediately*, with a loading skeleton appearing *only* in the content area.
- **Back Navigation:** Returning from a detail view to a list view (e.g., Person Detail -> People List) should feel snappier.

## 3. Non-Functional Requirements
- **Server-Side Rendering:** Maintain the current Next.js App Router server-side fetching strategy where appropriate.
- **Performance:** Minimizing Time to First Byte (TTFB) and First Contentful Paint (FCP) for dashboard routes.
- **Code Quality:** Ensure the refactored layout component adheres to existing "Jules" aesthetic and density.

## 4. Technical Approach (Proposed)
- **Layout Architecture:** The `src/app/(dashboard)/layout.tsx` is likely not utilizing the shared `AppLayout` correctly or is being unnecessarily unmounted. We will verify that `src/app/(dashboard)/layout.tsx` (or the root layout) correctly establishes the persistent context.
    - *Investigation Note:* `src/app/layout.tsx` wraps children in `AppLayout`. `(dashboard)/layout.tsx` is essentially a pass-through that checks auth. We need to ensure `AppLayout` isn't re-rendering unnecessarily due to key changes or prop churn.
- **Suspense Boundaries:** Review `loading.tsx` in `(dashboard)` and ensure it's providing a meaningful skeleton that matches the `ThreePaneLayout` structure, so the user doesn't see a layout shift.

## 5. Acceptance Criteria
- [ ] Navigating between `/dashboard` and `/dashboard/people` does NOT cause the Sidebar or Header to flicker or reload.
- [ ] Navigating from a list item to a detail view keeps the Sidebar stable.
- [ ] A proper loading skeleton is shown in the main content area during data fetching, while the shell remains visible.
- [ ] Authentication checks in `(dashboard)/layout.tsx` do not cause a double-render or redirect loop that forces a full reload.

## 6. Out of Scope
- Major refactoring of data fetching libraries (e.g., switching to SWR/TanStack Query) - we are sticking to Server Components for now.
- Redesigning the visual look of the Sidebar or Header.
