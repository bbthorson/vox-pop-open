# Bolt's Journal

## 2024-05-22 - [Example Entry]
**Learning:** This is a placeholder to initialize the journal.
**Action:** Replace with real learnings as they occur.

## 2025-12-27 - [Dashboard Performance]
**Learning:** The `DashboardClient` was re-rendering excessively due to prop drilling and lack of memoization on heavy child components like `ReplyDetailPanel`.
**Action:** Implemented `React.memo` for `ReplyDetailPanel` and pushed local state (like `playingId`) down into components or used composed event handlers to prevent parent re-renders.

## 2025-05-21 - [Hydration Performance]
**Learning:** The `hydratePrompt` function was calculating a SHA256 hash (`cid`) for every prompt record during hydration to support a future/unused feature (AT Protocol). This synchronous CPU-bound operation was running O(N) for list views, slowing down the dashboard.
**Action:** Removed the `cid` and `uri` calculation from `shared/utils/hydrators.ts` as they were optional and unused. Kept the fields in the schema for compatibility but omitted them in the hydrator.
