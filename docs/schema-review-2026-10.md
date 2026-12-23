---
status: active
last_validated: 2026-12-23
---

# Schema review, 2026-10-23

A read-only sweep of the Zod schemas in `packages/shared` and the places that
produce or consume them. Nothing here has been changed except where marked
**done**. Findings are ranked by how much damage the problem can do, not by how
cheap it is to fix.

**Rechecked against the code 2026-12-23.** Findings 2, 3 (the SQL half), 4 and 6
are fixed; their text below is the original finding, kept for the reasoning.
Still open: wider coverage for finding 1, the `as unknown as` casts in finding 3,
part of finding 5, and finding 7.

## What was already fixed while doing this

- **done** The owner's view of a replier is an allowlist (`ReplierForOwnerSchema`),
  not the full profile minus a denylist.
- **done** `lastActiveAt` removed from `ProfileViewSelfSchema` (no column, writer
  or reader).
- **done** `TimestampSchema` accepts only `Date` or an ISO-8601 string. The
  Firestore shapes and epoch numbers are gone; `openapi.json` lost ~540 lines of
  union noise.
- **done** Finding 2 (dead profile fields) and finding 6 (two unused request schemas) deleted; `ProfileViewSchema` is now an alias of `ProfileViewSelfSchema`, and the never-populated `settings` field went with them.
- **done** Finding 1, option 1: `expectNoUndeclaredFields` (`apps/vox-pop-api/src/testing/contract.ts`) checks a body against the committed `openapi.json`; applied to `/people` and the composed `/replies/feed` shape. Extend it to more routes as they are touched.
- **done** Finding 3. Every Postgres adapter in the BFF reads its rows through a Zod row schema (`parseRows`, or a per-row `safeParse` where a bad row is skipped rather than failing the read). Numbers go through `sqlNumber` and timestamps through `sqlDate` (`lib/sql-rows.ts`), because the drivers disagree: Neon returns `int8` (`count(*)`, `bigint`) as a string, PGlite as a number, and both return `numeric` as a string, so a bare `z.number()` passes every test and fails in production. `lib/sql-rows.test.ts` pins both encodings. Doing this found that #1100 had attached `getAccountBlock`'s row schema to `authUserHasBlueskyIdentity` instead, which made phone unbind throw for every Bluesky user; fixed, with a real-Postgres test.
- **done** Finding 4. The mirrors stay separate (the embed keeps `@vox-pop/shared` out of its iframe bundle, and mobile's import firewall keeps it off server modules), but each is now tested against the committed `openapi.json` by `vitest-config/wire-contract.ts`: a field the mirror reads that the server does not declare, a field it requires that the server may omit, or a type or enum value it would reject fails the test. Covered: `apps/embed/src/lib/api.contract.test.ts`, `apps/mobile/src/services/wire.contract.test.ts` (every mirror but call-forwarding, whose telephony worker publishes no OpenAPI), `packages/bff-client/antiphony-view-adapter.contract.test.ts`. The first run found `bff-client`'s reply mirror rejecting `aiStatus: 'gated'`, which dropped every gated reply from the web inbox; fixed. Earlier in the same finding: the composed reply wire schema and the legacy `ReplyView.author` parse `ReplierForOwnerSchema`, so no `tier`/counter defaults are invented.
- **done** `user-profile-read.ts` parses SQL rows with Zod and fails closed.

## Findings

### 1. Response schemas are documentation, not enforcement (highest)

Nothing in `apps/vox-pop-api/src` parses a handler's response against the schema
its route declares. TypeScript checks the shape at compile time, but structural
typing lets *extra* fields through (a spread of a wider object satisfies a
narrower response type). That is exactly how the full `ProfileView` reached the
prompt owner for months with every check green.

Consequence: any "this field is private" claim in a response schema is only as
good as the handler's discipline. Options, cheapest first:

1. A test helper that runs each route's declared 200 schema with `.strict()`
   against the handler output in the route tests. Catches extras in CI, costs
   nothing in production.
2. Build views by allowlist (what `toReplierForOwner` now does) wherever a view
   is a projection of a wider record.
3. Runtime response parsing in non-production only.

*2026-12-23:* option 1 exists as `expectNoUndeclaredFields`, but only two suites
call it (`people.test.ts` and `composed-reply-view.test.ts`). Every other route
is still unchecked.

### 2. The profile stack still carries dead and over-wide tiers (fixed)

`ProfileViewSchema` (the deprecated widest tier) declares `blockedUsers`,
`reportCount`, `isBanned`, `promptAudioUrl`, `totalPrompts` and
`favoritePromptId`. A repo-wide search finds no reader or writer outside the
schema file for any of them (the 2026-08-17 survey in migration 0004 said the
same). `followers`/`following` match only the `stats_*` columns, not the array
fields. These should be deleted, then `ProfileViewSchema` collapses into
`ProfileViewSelfSchema` and the "deprecated four-layer stack" is gone.

`usageIntent` is stored, written and returned on the self profile; it should stay
off every non-self shape (it now does for reply authors).

*2026-12-23:* `usageIntent` is declared on `ProfileViewDetailedSchema`, not the
self schema. Nothing but the self schema extends that tier today, so it does not
leak, but a new user of the detailed tier would expose it.

### 3. Raw SQL casts instead of row schemas (SQL half fixed)

Only `api-keys.ts` and `user-profile-read.ts` validate rows with Zod. The rest
use `as SomeRow[]` or an inline `as {…}[]`. By file, most first:
`admin-user-directory.ts` (6), `organizations-dependencies.ts` (5),
`reply-app-enrichment.ts` (4), `prompt-app-state.ts` (3), then twos and ones in
`user-auth.ts`, `screening-dependencies.ts`, `person-enrichments-dependencies.ts`,
`idempotency-store.ts`, `call-forwarding-dependencies.ts`,
`atproto-oauth-store.ts` and seven others. Do the ones that return PII or gate
access first: `user-auth.ts`, `admin-user-directory.ts`,
`organizations-dependencies.ts`, `people-projection.ts`.

There are also ~25 `as unknown as` casts across the BFF, shared, bff-client and
mobile (excluding tests); each one is a place a schema was skipped.

*2026-12-23:* the BFF's Postgres adapters no longer cast rows to a row type. The
`as unknown as` casts remain, about 30 outside tests, and most are now
`apps/mobile` reading its local SQLite rows (`contacts.ts`, `inbox.ts`,
`screening.ts`, `outbox.ts`).

### 4. Duplicate client-side schemas that can drift (fixed by contract tests)

- `apps/embed/src/lib/api.ts` defines its own `AudioEmbedViewSchema`,
  `PromptViewSchema` and `ProfileViewSchema`.
- `apps/mobile/src/services/reply-wire.ts` and `prompt-wire.ts` define
  `ReplyWireSchema`, `PromptWireSchema` and friends. Some of this is deliberate
  (mobile is local-first and carries epoch ms), but nothing ties these to the
  server schemas except comments saying "keep it honest".
- `packages/bff-client/antiphony-view-adapter.ts` parses a reply `author` with
  the wide `ProfileViewSchema`, so a narrower author gets defaults filled in
  (`tier: 'free'`, `unreadReplyCount: 0`) that were never sent. It should parse
  `ReplierForOwnerSchema`.

Proposal: the wire shape lives once in `packages/shared`; mobile and embed derive
their parsers from it (`.pick`, `.extend`, or a documented transform), and a
contract test fails when a derived schema stops covering the server's.

### 5. Loose escape hatches in published schemas

`z.unknown()` / `z.record(z.string(), z.unknown())` appear in response schemas
that a client has to code against: `organizations.ts` (the public org `prompts`
array, and two member responses), `connectors-system.ts` and
`api-codecs.ts` (`settings`, `params`, `result`), and
`ConnectorConfigRecordSchema.settings`. The `openapi.json` entries for those say
"any object". Two of them are real unknowns (connector settings differ per
connector); the organization ones are just unwritten schemas.

*2026-12-23:* the public org `prompts` array is typed now
(`AntiphonyPromptSummarySchema`). The two member responses in `organizations.ts`
are still `z.record(z.string(), z.unknown())`. The admin audit `params` and
`result` live in `packages/shared/admin-codecs.ts`.

### 6. Exported schemas nothing uses (fixed)

Of 102 exported `*Schema` constants in `packages/shared`, two are referenced only
by their own file: `UpdateReplyStatusRequestSchema` and
`BulkReplyActionRequestSchema` in `api-codecs.ts`. Delete or wire them.

### 7. Smaller items

- The reply-scorer parses model output with `z.unknown()` fields
  (`lib/reply-scorer.ts`) and narrows afterwards; worth a typed schema.
- `TimestampSchema` is still used for response fields. Its inferred type is
  `Date` but the wire is a string; the OpenAPI output is now correct (string
  date-time) but TypeScript consumers of the generated types see `Date`. A
  separate response-side timestamp type would close this.
- `mobile` `reply-wire.ts` `toEpochMs` still accepts numbers defensively.

## Suggested order for what is left

1. Finding 1: call `expectNoUndeclaredFields` from more route tests, those that
   return PII first.
2. Finding 5: write the two organization member response schemas.
3. Finding 3: row schemas for mobile's local SQLite reads.
4. Finding 7.
