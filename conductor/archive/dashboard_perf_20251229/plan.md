# Implementation Plan: Dashboard Layout & Performance Refactor

This plan outlines the steps to fix layout thrashing and improve perceived performance in the dashboard routes.

## Phase 1: Investigation & Baseline (Current State) [checkpoint: 805bc5f]
Goal: Confirm the root cause of layout unmounting and establish a baseline for performance.

- [x] Task: Research global layout usage across all routes (public, focus, dashboard) to ensure reusability and avoid duplication.
- [x] Task: Audit `src/components/layout/AppLayout.tsx` and `src/app/layout.tsx` for unnecessary re-renders.
- [x] Task: Create a baseline E2E test to detect "Full Page Reloads" (verifying if Sidebar unmounts). [13ba2c4]
- [x] Task: Conductor - User Manual Verification 'Phase 1: Investigation & Baseline' (Protocol in workflow.md) [805bc5f]

## Phase 2: Layout Architecture Refactor [checkpoint: 5f6d0f8]
Goal: Ensure the `(dashboard)` route group utilizes a persistent shell that does not re-mount.

- [x] Task: Refactor `src/app/(dashboard)/layout.tsx` to integrate seamlessly with the persistent `AppLayout` shell. [37aed25]
- [x] Task: Write unit tests for `AppLayout` to ensure it preserves state/mounting across path changes within the same variant. [37aed25]
- [x] Task: Implement the refactor and verify the Sidebar/Header no longer "flicker" on navigation. [37aed25]
- [x] Task: Conductor - User Manual Verification 'Phase 2: Layout Architecture Refactor' (Protocol in workflow.md) [5f6d0f8]

## Phase 3: Granular Loading States (Suspense) [checkpoint: 2e0cad9]
Goal: Use Next.js Suspense and `loading.tsx` to provide instant feedback while data fetches.

- [x] Task: Refine `src/app/(dashboard)/loading.tsx` to match the `ThreePaneLayout` skeleton precisely. [8558061]
- [x] Task: Update `DashboardClient` and `PeopleClient` to use internal Suspense boundaries for data-heavy panels. [a637247]
- [x] Task: Implement "Instant Loading States" for Sidebar transitions. [0b20cc4]
- [x] Task: Conductor - User Manual Verification 'Phase 3: Granular Loading States' (Protocol in workflow.md) [2e0cad9]

## Phase 4: Final Verification & Quality Gates [checkpoint: f4011b2]
Goal: Ensure all requirements are met and no regressions are introduced.

- [x] Task: Verify fix for "Detail to List" navigation lag. [8d3a2a9]
- [x] Task: Run full test suite and verify >80% coverage on modified files. [9f3ff8e]
- [x] Task: Perform manual verification on mobile (responsive check). [f4011b2]
- [x] Task: Conductor - User Manual Verification 'Phase 4: Final Verification & Quality Gates' (Protocol in workflow.md) [f4011b2]
