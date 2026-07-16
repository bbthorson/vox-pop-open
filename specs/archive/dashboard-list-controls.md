# Dashboard list controls (shared sort/filter)

Status: **phases 1 + 2 shipped** (2026-06-22).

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

## Phase 2 — Replies sort (shipped)

Replies now has an honest server-backed sort, unlike People/Performance (whose
sort is purely client-side over a bounded, already-loaded set).

**Where the sort actually happens.** The feed endpoint *reads* as cursor-paginated,
but `ReplyService.listReplyFeed` (`packages/core/services/replies.ts`) loads the
viewer's whole reply set into memory (`loadAndFilterReplies`) and does the sort +
cursor slice **in memory**. The `.orderBy('createdAt','desc')` in
`replies-dependencies.ts` therefore does **not** determine final order — so Phase 2
did *not* touch the Firestore query. The change is entirely in the in-memory
comparator + cursor-direction logic. (A client-only toggle was still wrong: it
would only reorder the pages already fetched, not page 2+.)

What shipped:
1. `order=newest|oldest` query param on `GET /api/v1/replies/feed` (default
   `newest`), threaded into `listReplyFeed`'s pagination arg.
2. `listReplyFeed` flips the createdAt comparator by `order` and flips the cursor
   "past the cursor" test (`ts < cursor.ts` for newest, `ts > cursor.ts` for
   oldest). The secondary **id-ascending** tiebreak stays the same in both
   directions so `id > cursorId` advances consistently.
3. `RepliesTab` seeds `order: 'newest'` (session-only, **not** URL-synced, so the
   SSR feed seed stays valid on first paint; preserved across popstate via
   `...prev`). `use-reply-feed` omits the default `newest` from the query string so
   the first page is byte-identical to the SSR-seeded request and hits its cache.
4. `REPLY_SORT_OPTIONS` in `config/dashboard-controls.ts` + a `sort` slot on the
   Replies `ListControls`.
5. Tests: core service (oldest ordering + oldest-first cursor pagination), route
   (forwards `order`, defaults to `newest`, 400s on unknown value). Ships through
   the public mirror (core-api + packages/core are synced subtrees).

## Related
- `docs/feature-gates.md` — if any sort/filter dimension becomes paid.
- `packages/shared/types/channels.ts` — the descriptor-registry precedent.
