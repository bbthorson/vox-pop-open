# Track: Legacy Field Refactor & Schema Standardization

## Goal
Remove legacy top-level fields from `PromptView` and `ReplyView` schemas to fully align with the AT Protocol-style data model (`record` and `author` nesting). Standardize API request validation by introducing missing Zod schemas.

## Phases

### Phase 1: Component & Hook Refactor
Update all UI components and hooks to access data via nested `record` and `author` objects instead of deprecated top-level fields.

- [x] **Task 1.1:** Refactor `PromptListItem.tsx` to use `prompt.record.title`, `prompt.record.status`, etc.
- [x] **Task 1.2:** Refactor `ReplyListItem.tsx` to use `reply.record.createdAt`, `reply.author.handle`, etc.
- [x] **Task 1.3:** Refactor `RecentPromptsListClient.tsx` and ensure client-side listeners construct valid nested objects.
- [x] **Task 1.4:** Update `use-dashboard-data.ts` to use nested IDs for filtering and state.
- [x] **Task 1.5:** Scan for other usages (search for `.title`, `.handle`, `.audioUrl` on View objects) and fix.

### Phase 2: API Schema Standardization
Create missing request schemas and enforce them in API routes.

- [x] **Task 2.1:** Create `CreatePromptRequestSchema` in `shared/api-codecs.ts`.
- [x] **Task 2.2:** Create `UpdateProfileRequestSchema` in `shared/api-codecs.ts`.
- [x] **Task 2.3:** Update API routes (`src/app/api/...`) to use these new schemas for validation.

### Phase 3: Schema Cleanup
Remove the deprecated fields from the Zod definitions to prevent regression.

- [x] **Task 3.1:** Remove deprecated fields from `PromptViewSchema` in `shared/types/views.ts`.
- [x] **Task 3.2:** Remove deprecated fields from `ReplyViewSchema` in `shared/types/views.ts`.
- [x] **Task 3.3:** Run type check (`npm run typecheck`) to ensure no lingering usages remain.

## Context
- **Legacy Pattern:** `prompt.title`, `prompt.handle`
- **Target Pattern:** `prompt.record.title`, `prompt.author.handle`
- **Source of Truth:** `shared/types/views.ts`