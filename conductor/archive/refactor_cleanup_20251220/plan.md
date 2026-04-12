# Track Plan: Refactor & Cleanup: Dashboard & Type Safety

## Phase 1: Dashboard Decomposition [checkpoint: ecc5736]
- [x] Task: Create `useDashboardNavigation` hook to handle URL state and back actions e7eb8ba
- [x] Task: Create `useDashboardData` hook to encapsulate Infinite Queries and Reply queries 9b634ff
- [x] Task: Extract presentational panels into separate component files cd11856
- [x] Task: Conductor - User Manual Verification 'Phase 1: Dashboard Decomposition' (Protocol in workflow.md) ecc5736

## Phase 2: Type Safety Hardening [checkpoint: 24399b8]
- [x] Task: Audit and fix `any` types in `src/services/` edafd89
- [x] Task: Audit and fix `any` types in `src/hooks/` edafd89
- [x] Task: Update unit tests to use stricter types for mocks edafd89
- [x] Task: Conductor - User Manual Verification 'Phase 2: Type Safety Hardening' (Protocol in workflow.md) 24399b8

## Phase 3: Legacy Code Cleanup [checkpoint: 24399b8]
- [x] Task: Remove `creatorId` fallback logic from `shared/types/records.ts` edafd89
- [x] Task: Remove `creatorId` fallback logic from `shared/types/storage.ts` edafd89
- [x] Task: Clean up deprecated methods in `PromptService` edafd89
- [x] Task: Conductor - User Manual Verification 'Phase 3: Legacy Code Cleanup' (Protocol in workflow.md) 24399b8

