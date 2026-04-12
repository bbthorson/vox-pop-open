# Track Spec: Refactor & Cleanup: Dashboard & Type Safety

## Overview
This track aims to reduce technical debt by decomposing the monolithic `Dashboard.tsx` component, improving type safety across the project by eliminating `any` types, and removing legacy code that is no longer needed after the `creatorId` to `authorId` migration.

## Requirements

### 1. Dashboard Decomposition
- **Logic Extraction:** Extract URL state management and navigation logic into a custom hook `useDashboardNavigation`.
- **Data Extraction:** Extract prompt and reply fetching logic into a custom hook `useDashboardData`.
- **Component Splitting:** Break down `Dashboard.tsx` into smaller, presentational components (e.g., `PromptPanel`, `ReplyPanel`, `DetailPanel`).
- **Effect Reduction:** Refactor cascading `useEffect` hooks to use derived state or event handlers where possible.

### 2. Type Safety Hardening
- **Eliminate `any`:** Systematically search for and replace `any` with strict types, generics, or `unknown` (with proper type guards).
- **Test Hardening:** Improve types in test files where `any` is used for mocking. Use `vi.Mocked` or similar utility types.
- **Lint Enforcement:** Enable or strictly follow `no-explicit-any` rule in the areas being refactored.

### 3. Legacy Code Cleanup
- **Field Migration:** Remove all `z.preprocess` logic and fallback code related to `creatorId`.
- **Service Cleanup:** Deprecate and remove service methods that were only kept for backward compatibility.
- **Documentation Update:** Ensure all internal documentation reflects the final `authorId` schema.

## Technical Implementation Notes
- **Incremental Refactoring:** Perform changes in small, testable steps to avoid breaking the dashboard.
- **Regression Testing:** Run existing Vitest and Playwright tests after each refactor to ensure no functionality is lost.

