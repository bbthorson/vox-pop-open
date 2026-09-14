# Dashboard list controls (shared sort/filter)

Status: **superseded in part.** Phase 1's structure survives and is the shape the
dashboard still uses. Phase 2 (a newest/oldest sort on the Inbox) was **removed**
when the reply feed moved to Antiphony, and the component it names was renamed.
Read `specs/architecture.md` for the current topology; this file is kept for the
argument, and for the record of what happened to phase 2.

Last reconciled with the code: 2026-09-14.

## Problem

Every dashboard tab (People, Performance, Replies) had a search box plus one
dropdown — but the dropdown meant **sort** on People/Performance and a **view
filter** on Replies, and no tab could have both. The old shared component
(`PanelSearchFilter`) modelled a single generic select, so the inconsistency was
baked in.

## Design

A shared control bar with three slots:

- `search` — always present.
- `filter?` — optional "what's shown" select.
- `sort?` — optional "how it's ordered" select.

Each tab declares whichever slots apply via a **per-tab descriptor** in
`apps/web/src/config/dashboard-controls.ts`. The sort/filter *logic* stays out of
the components; the descriptors are value/label pairs. Same registry pattern as
`packages/shared/types/channels.ts`.

## Phase 1 — shipped, and still how it works

- `ListControls` + `config/dashboard-controls.ts`.
- People + Performance → `sort` slot; Replies → `filter` slot.
- Old `PanelSearchFilter` removed.

No behaviour change — pure consolidation. The win was structural.

### What changed since

**`ListControls` is now `PanelFilter`** (`components/layout/PanelFilter.tsx`),
and it lives *inside* the `PanelHeader`'s trailing slot rather than in a bar of
its own below it. That third bar cost ~48px on a phone — a reply and a half of
list — to hold one or two selects. The visible `<label>` went with it and
survives as the trigger's accessible name; apps/mobile's port had already dropped
the caption for the same reason. `PanelSearch` took the header's leading slot at
the same time.

**The descriptors moved to `packages/shared`.** All three option lists now live
beside the rules that interpret them — `types/people.ts`, `types/replies.ts` and
`types/prompts.ts` — because apps/mobile grew the same screens and cannot import
from apps/web. `config/dashboard-controls.ts` is a re-export shim so existing
import sites keep working. Prompts was the last to move (2026-09-14).

## Phase 2 — Replies sort: shipped, then removed

Phase 2 gave the Inbox an `order=newest|oldest` param, implemented as an
in-memory comparator plus cursor-direction flip inside
`ReplyService.listReplyFeed` (`packages/core/services/replies.ts`).

**None of that exists any more.** `packages/core` and `apps/core-api` were
deleted in Stream 4 E2; the canonical feed is Antiphony's, reached over HTTP, and
`GET /posts` has no `order` param. Forward cursor pagination over a newest-first
feed cannot yield oldest-first without draining the whole inbox, so the control
was removed rather than left as a toggle that did nothing to page 2.

The Inbox therefore has **no sort slot today**, on web or mobile, and
`REPLY_SORT_OPTIONS` does not exist. `ReplyFeedPanel` and
`config/dashboard-controls.ts` both carry a note saying why. Restore it when
Antiphony learns to order — see tech-debt #9, archived to
`docs/archive/tech-debt-resolved-2026H1.md`.

The phase-2 argument that *does* still hold: a client-only sort toggle would have
been wrong even then, because it reorders only the pages already fetched.

## What each tab exposes today

| Tab | Search | Filter | Sort |
|---|---|---|---|
| **Prompts** | title + description, client-side | `PROMPT_STATUS_OPTIONS` (Live / Archived / All) | `PROMPT_SORT_OPTIONS` (Recent activity / Newest / Most replies) |
| **Inbox** | transcripts, server-side, 2-char minimum | `REPLY_VIEW_OPTIONS`, plus a per-prompt scope chip | — (see phase 2) |
| **Relationships** | label + phone, client-side | — | `PEOPLE_SORT_OPTIONS` (Recent / Most Active / Name) |

Three things worth knowing about that table:

**There is no "Highest engagement" prompt sort.** There was, and it sorted on
`PromptView.analytics.avgEngagementScore` — which no composed read populates, and
never has: `antiphony-view-adapter.ts` builds `analytics` from the reach counters
alone, and the engagement rollup is the separate F4 work. Every prompt compared
equal, `Array.prototype.sort` is stable, so choosing it left the list exactly as
it found it. Removed 2026-09-14; it comes back in the same commit that starts
populating the field.

**The Inbox's prompt scope is a chip, not a picker.** It is applied by clicking
the prompt pill on a reply row and cleared from a chip in the scope strip under
the header. The chip exists because the pill used to be the only way to clear it:
scope to a prompt, switch the View to one with no matching replies, and every row
— and therefore every pill — disappeared while the filter stayed on.

**Search is deliberately not uniform.** The Inbox's is a network call against
`/replies/search`, so it debounces and waits for two characters. The other two
filter an already-loaded list in memory, so they run from the first keystroke.
Same affordance, different cost, and the minimum only exists where there is a
request to spend.

## Durability

All three tabs mirror their arrangement to the URL, so a view survives a refresh
and can be linked to. The params are **tab-scoped** (`promptSort`,
`promptStatus`, `promptQ`, `peopleSort`, `peopleQ`, and the Inbox's `status`,
`readStatus`, `promptId`, `q`) because `UnifiedDashboardClient` mounts all three
tabs at once and hides the inactive ones with CSS — a shared `q` would have the
Inbox firing `/replies/search` for text typed into another tab's box.

Values equal to their default are omitted, so the landing URL stays clean and
`?promptSort=lastReply` cannot drift from "no param" as two spellings of one
state. Arrangement is written with `replaceState` (`useUrlSyncedViewState`) while
*selection* pushes (`useUrlSyncedSelection`): adjusting a list is continuous —
search is typed a character at a time — and pushing per keystroke turns Back into
a slow backspace.

Until 2026-09-14 only the Inbox did any of this; Prompts and Relationships held
sort and search in component state, so choosing a sort and refreshing discarded
it silently.

## Related
- `docs/feature-gates.md` — if any sort/filter dimension becomes paid.
- `packages/shared/types/channels.ts` — the descriptor-registry precedent.
- `docs/ux-audit-2026-07.md` — the audit these controls were re-examined against.
