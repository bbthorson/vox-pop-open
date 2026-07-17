---
name: split-to-enrichments
description: Migrate one or more fields off a canonical `<Resource>Record` into the tier-2 enrichments namespace at `enrichments/<resource>/items/{id}`. Use when the user asks to "split <field> into enrichments", "move <field> out of <Resource>Record", or otherwise apply the data-separation pattern from `specs/data-separation.md` § 3 to another feature. Canonical worked example: the reply-notes split done in PR #403. Replicates that recipe for fields on other records (organization fields, profile fields, prompt CRM fields, etc.).
---

# Split a field into the enrichments namespace

The data-separation rule (`specs/data-separation.md` § 3): per-author or per-viewer CRM/commercial data doesn't belong on canonical records. It lives in a sibling Firestore namespace at `enrichments/<resource>/items/{id}`, owned by tier-2 services, lifted into the matching View at hydration time when the viewer has authoring privileges.

This skill walks through the migration recipe. The first time it was applied (reply notes, PR #403) had ~12 distinct change-sites; this skill captures all of them so future splits are mechanical.

## Prerequisites (hard checks — don't skip)

1. **Read `specs/data-separation.md` § 3** to confirm the field actually belongs in enrichments — not canonical (because it's part of the open-core primitive) and not view-only (because it's never written to Firestore).
2. **Identify the canonical record + schema location.** Typically `packages/shared/types/records.ts` (`<Resource>RecordSchema`).
3. **Identify all consumers of the field.** Grep first; surprises (mobile app, RSS feed, embed widget) become work later if missed.
   ```bash
   grep -rn "record\.<fieldName>\|<resource>\.\<fieldName>" --include="*.ts" --include="*.tsx" apps packages functions | grep -v node_modules
   ```
4. **Confirm there's a working hydrator for the resource.** All splits depend on the hydrator being the merge point. If hydration goes through `HydrationService.hydrate<Resource>(s)` in `packages/core/services/hydration.ts`, you're set. If the resource bypasses the hydrator, this skill doesn't fully apply — the merge has to be added at whatever the equivalent point is.

If any prereq fails, explain what's missing and stop.

## Inputs

- **Resource** (e.g., `reply`, `prompt`, `organization`, `profile`). Lowercase singular.
- **Field(s) to move** — usually one (`notes`), occasionally a small bundle (`{ notes, rating, tags }`).
- **Whether other tier-2 services will write to this enrichment** — affects security rules and deps interface scope.

## The change-site inventory (the full list)

Every split touches these places. Use this as a checklist; skip a step only if you've explicitly verified it doesn't apply.

### Schema changes (`packages/shared`)

- [ ] `types/records.ts`: REMOVE field from `<Resource>RecordSchema`. The schema is the contract; if the field stays here, Zod parsing will preserve it and the split is broken at the seam.
- [ ] `types/records.ts`: ADD `<Resource>EnrichmentRecordSchema` if not already there. Shape: `{ id: z.string(), ...enrichmentFields }`. Export the type via `z.infer`.
- [ ] `types/views.ts`: ADD field to top-level of `<Resource>ViewSchema` as optional. JSDoc with `@private` so the intent is clear.
- [ ] `types/views.ts`: ADD field to `<Resource>ViewPublicSchema.omit({ <field>: true })`. Public callers must never see the lifted enrichment.
- [ ] `types/views.ts`: UPDATE `to<Resource>ViewPublic` to strip the top-level field. Mirror the existing `listenerPhoneNumber` strip pattern.

### Service-layer interface (`packages/core`)

- [ ] `services/<resource>-dependencies.ts`: ADD three methods to `<Resource>Dependencies` interface:
  - `get<Resource>EnrichmentById(id): Promise<<Resource>EnrichmentRecord | null>`
  - `get<Resource>EnrichmentsByIds(ids[]): Promise<Map<string, <Resource>EnrichmentRecord>>`
  - `update<Resource>Enrichment(id, updates: Partial<Omit<...>>): Promise<void>` — uses `set` with `{ merge: true }` so first write creates the doc.

- [ ] `services/hydration-dependencies.ts`: ADD `get<Resource>EnrichmentsByIds(ids[])` (mirror of the deps method above). The hydrator owns this layer's enrichment fetch.

- [ ] `services/hydration.ts`: UPDATE the single-resource `hydrate<Resource>(record, ...)` method to accept an optional `preloadedEnrichment` parameter (the entire enrichment record, since future enrichments may carry multiple fields beyond `notes`). UPDATE the list methods (`hydrate<Resource>s`, `hydrate<Resource>sWithRecipient`) to batch-fetch enrichments via `this.deps.get<Resource>EnrichmentsByIds(records.map(r => r.id))` when `includePrivateData: true`. Map enrichment docs into a `Map<id, EnrichmentRecord>` and pass per-record into `hydrate<Resource>`. Extract this into a `private async fetchEnrichmentFor<Resource>(records)` helper to avoid duplication between the two list methods.

- [ ] `services/<resource>.ts`: UPDATE the write method (`update<Resource>Notes` style) to write through `this.deps.update<Resource>Enrichment(...)` instead of `this.deps.update<Resource>({...})`.

### Firebase-backed binding implementations

Both apps need updates because both wire up the deps.

- [ ] `apps/core-api/src/adapters/outbound/firebase/<resource>-dependencies.ts`: ADD a `<resource>EnrichmentsCollection()` helper, a `parse<Resource>EnrichmentDoc()` helper (with logger error on schema-validation failure), and implementations of the three new methods. Use `getAll` for batch reads with the 1000-ref chunk cap. Use `set` with merge for writes.
- [ ] `apps/web/src/services/<resource>-dependencies.ts`: same pattern. **Use the same helper structure** (collection helper + parse helper) — don't inline. Review will flag the inconsistency otherwise (this was caught in PR #403's review).
- [ ] `apps/web/src/services/hydration-dependencies.ts`: ADD `get<Resource>EnrichmentsByIds` method that delegates to the local `firebaseReplyDependencies` (or whichever binding) via STATIC import. Not `await import()` — see the post-#403 PR #405 fix; dynamic imports in server-only Next.js code behave inconsistently across dev/prod bundling.
- [ ] `apps/core-api/src/adapters/outbound/firebase/hydration-dependencies.ts`: same delegation, also static import.

### Route handlers

- [ ] `apps/core-api/src/adapters/inbound/rest/<resource>.ts`: Find the `PATCH /:id/<field>` or `update-<field>` route. It calls `<resource>Service.update<Resource><Field>(...)`. The service-layer change above is enough — the route doesn't need to know about enrichments at all. Verify nothing else in the file writes to the canonical record's now-missing field.

### UI

- [ ] `apps/web/src/components/...`: Find readers of `<resource>.record.<field>` → change to `<resource>.<field>` (top-level on the View). Each consumer is a one-line change. The write call (POST/PATCH) doesn't change.
- [ ] `apps/mobile/...`: Same.

### Firestore security rules

- [ ] `firestore.rules`: ADD a rule block for `enrichments/<resource>/items/{id}`:
  ```
  match /enrichments/<resource>/items/{id} {
    allow read, write: if false;
  }
  ```
  Client-side reads + writes are denied because enrichment data only flows through tier-2 services (Admin SDK bypasses rules).

### One-time data migration

- [ ] `scripts/migrate-<resource>-<field>-to-enrichments.ts`: Idempotent migration script. Two-phase write per doc (enrichment first, then strip canonical) so partial failures are recoverable. `--dry-run` flag. Use `.stream()` not `.get()` — pre-beta the collection is small, but the script needs to scale.

  **IMPORTANT**: confirm the file is actually tracked by git after `git add -A`. The top-level `/scripts` is gitignored except for allow-listed files (see PR #404). Add an `!` line in `.gitignore` for your migration script.

### Test updates

For each test that fixtures the canonical record with the field:
- [ ] Move the field from inside `record: { ..., <field>: 'X' }` to top-level of the View fixture: `{ record: {...}, <field>: 'X' }`.
- [ ] Update assertions from `body.x.record.<field>` to `body.x.<field>`.

Files typically affected:
- `apps/core-api/src/adapters/inbound/rest/<resource>.test.ts`
- `apps/core-api/src/adapters/inbound/rest/<resource>-feed.test.ts` (if exists)
- `apps/core-api/src/adapters/inbound/rest/<resource>-search.test.ts` (if exists)
- `apps/core-api/src/adapters/inbound/rest/prompts-<resource>.test.ts` (if exists)
- `apps/web/src/lib/api/server-proxy-http.test.ts` (for the `<resource>` HTTP impl)
- `apps/web/src/services/<resource>.test.ts` — the mock `<Resource>Dependencies` object needs the three new methods stubbed: `vi.fn().mockResolvedValue(null)`, `vi.fn().mockResolvedValue(new Map())`, `vi.fn().mockResolvedValue(undefined)`.

## Verification

```bash
npm run typecheck --workspaces
cd apps/core-api && npx vitest run
cd apps/web && npx vitest run
cd packages/shared && npx vitest run
```

All four should be green. If apps/web or core-api shows test failures with "expected X to be undefined" — you missed a fixture migration (record-nested → top-level).

## Migration playbook

Order of operations for deploying:

1. Run the migration script in **dry-run** mode against production data; verify the count + per-doc log makes sense.
2. Merge the PR.
3. Wait for the App Hosting deploy to roll out.
4. Run the migration script for real (without `--dry-run`).
5. Refresh the UI; verify the field still displays correctly post-migration.

**Don't run the migration BEFORE the PR is merged** — the new code is what reads from the enrichments namespace. If you migrate first, the still-deployed old code can't see the moved data and the field appears blank.

**Don't run the migration AFTER too much time has passed** without verifying the production deploy actually picked up the new code — same blank-field outcome from the opposite direction.

## Common gotchas

- **Schema must remove the field from `<Resource>RecordSchema`.** Zod strips unknown fields on `safeParse`, so if you leave the field on the schema, the canonical record will keep "owning" it and the split is broken. This was the entire point of the dead-CRM-field cleanup in PR #403's first commit.
- **The `items/` segment in the Firestore path is required.** Firestore paths alternate `collection/doc/collection/doc/...`. `enrichments/<resource>/{id}` is a 3-segment path which is not valid; `enrichments/<resource>/items/{id}` is valid (collection → doc → collection → doc). The spec used to show the shorter form ambiguously — Gemini caught this in PR #404.
- **The hydrator's `includePrivateData` flag is the consent gate.** Non-author viewers must NEVER see enrichment data. Verify this with tests: anonymous viewer, fake non-author viewer, fake author viewer — only the third should see the field.
- **`toReplyViewPublic` (or equivalent) must strip the lifted top-level field** for non-authors. The hydrator gating is one defense; the strip is defense-in-depth in case a future caller bypasses the gate.
- **apps/web hydration-dependencies must use a STATIC import** of the reply-deps binding. See PR #405 for the fix when dynamic imports caused production SC render failures.
- **Comment migrations alongside code migrations.** Stale comments referencing `record.<field>` will mislead readers. Grep for them.
