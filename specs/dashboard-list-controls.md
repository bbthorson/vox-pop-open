# Dashboard list controls (shared sort/filter)

Status: **phase 1 shipped** (2026-06-22). Phase 2 (Replies server-sort) pending.

## Problem

Every dashboard tab (People, Performance, Replies) had a search box plus one
dropdown — but the dropdown meant **sort** on People/Performance and a **view
filter** on Replies, and no tab could have both. The old shared component
(`PanelSearchFilter`) modelled a single generic select, so the inconsistency was
baked in.

## Design

A shared **`ListControls`** bar with three slots:

- `search` — always present.
- `filter?` — optional "what's shown" select (the Replies view).
- `sort?` — optional "how it's ordered" select (People, Performance).

Each tab declares whichever slots apply via a **per-tab descriptor** in
`apps/web/src/config/dashboard-controls.ts` (`PEOPLE_SORT_OPTIONS`,
`PERFORMANCE_SORT_OPTIONS`, `REPLY_VIEW_OPTIONS` + their value-union types). The
sort/filter *logic* stays in each panel; the descriptors are just value/label
pairs, centralized so the option lists live in one place. Same registry pattern
as `packages/shared/types/channels.ts`.

```
ListControls
  search  ─ flex-1
  filter? ─ labeled select  ("what")   ← Replies
  sort?   ─ labeled select  ("how")    ← People, Performance
```

## Phase 1 — shipped

- `components/layout/ListControls.tsx` + `config/dashboard-controls.ts`.
- People + Performance → `sort` slot (client-side sort, unchanged behaviour).
- Replies → `filter` slot (the view selector, unchanged behaviour).
- Old `PanelSearchFilter` removed (all three panels migrated).

No behaviour change — pure consolidation. The win is structural: one control,
consistent slots, and Replies now has a place to grow a `sort` slot.

## Phase 2 — Replies sort (pending)

Replies has **no sort** today, unlike the other two tabs. Adding an honest one is
not client-side: the replies feed is **cursor-paginated server-side**
(`GET /api/v1/replies/feed`, `.orderBy('createdAt', 'desc')` in
`replies-dependencies.ts`, no `order` param). A client-only toggle would only
reorder the loaded pages.

The fix:
1. Add an `order=newest|oldest` (asc/desc) query param to `/replies/feed`; thread
   it into the Firestore `orderBy` and make the **cursor direction** respect it.
2. Wire the `RepliesTab` `useInfiniteQuery` to pass `order`.
3. Add a `sort` slot to the Replies `ListControls` (`REPLY_SORT_OPTIONS`).
4. Tests across both layers. Ships through the public mirror (core-api is synced).

## Related
- `docs/feature-gates.md` — if any sort/filter dimension becomes paid.
- `packages/shared/types/channels.ts` — the descriptor-registry precedent.
