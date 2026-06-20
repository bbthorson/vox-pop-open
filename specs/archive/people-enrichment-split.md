# People Enrichment Split — design pass

> **Status:** Design draft — no code. Captured 2026-05-24 because the
> `specs/data-separation.md` § 11 candidate ("People enrichment split")
> turned out to be more design-question than mechanical migration once
> I went to implement it. The reply-notes split (PR #403) was easy
> because there was already a canonical `ReplyRecord` with a `notes`
> field on it to move. The "people" surface has no equivalent — the
> data either lives in places that are already separate, or doesn't
> exist yet.
>
> This doc proposes a `personId` model, names the fields the enrichment
> namespace should own, and lays out a migration plan. It explicitly
> recommends **not implementing this yet** until the apps/relationships/
> deployable is on the near-term roadmap.
>
> **Companion doc:** [`specs/people-lexicon-prior-art.md`](./people-lexicon-prior-art.md)
> covers the lexicon side — what AT Protocol primitives exist for
> contacts/people, what shapes we'd reuse, and the two-lexicon model
> (`com.voxpop.people.contact` record + `com.voxpop.people.*` RPC)
> for the eventual `apps/relationships/` surface.
>
> **Update (2026-06): built, and now being extended.** The "do not
> implement yet" recommendation below (§ 7–8) was **superseded** —
> `apps/relationships/` was extracted as a tier-2 service (PR #574), the
> `PersonEnrichmentRecord` (Option D keying, § 2/§ 4) ships with
> `notes` / `tags` / `aliases`, and `GET /people/merge-map` +
> per-target notes/merge routes are live. The mobile redesign now
> **extends** this surface — see **§ 9** for the new CRM fields and the
> opt-in discovery directory. The authoritative product context is
> [`mobile-app.md`](./mobile-app.md) (§ 5, § 7); this doc is the
> relationships-service design detail it points back to.

## 1. Current state — what "people" data actually exists today

The "people" feature in the dashboard is **fully derived**, not stored:

```
feedService.getPeopleData(uid) {
  → load creator's prompts (canonical)
  → load each prompt's replies (canonical)
  → aggregate unique repliers by reply.author.id → Replier[]
  → enrich with phone + profile basics → EnrichedReplier[]
}
```

There is no canonical `PersonRecord` schema (verified by listing every
`export const *RecordSchema` in [packages/shared/types/records.ts](../packages/shared/types/records.ts)).
The currently-stored data that *would* belong to a person:

| Field | Where it lives now | Storage owner |
| :--- | :--- | :--- |
| Replier handle / displayName / avatar | `users/{uid}` (Firestore UserRecord) | Canonical |
| Phone number | **Firebase Auth** (not Firestore) — fetched at hydration via `auth.getUsers([uid])` and grafted onto `EnrichedReplier.phoneNumber` | External (Firebase Auth) |
| CRM notes + tags | `users/{viewerUid}/crm/{targetHandle}` — per-viewer subcollection. Implemented in [apps/core-api/src/lib/crm-notes-store.ts](../apps/core-api/src/lib/crm-notes-store.ts) | Tier 2 (today living in core-api as a small helper, not a service) |
| Reply aggregates (totalReplies, firstReplyAt, lastReplyDate) | Computed at request time from canonical `replies/*` | Derived |
| Identity-merge state (e.g. "this anonymous handle + this phone = same person") | **Does not exist** anywhere today | n/a |

So the spec's stated goal — *"Phone + CRM-merge fields still co-located
with the canonical record; move them into enrichments/people/items/{id}"*
— is overstated. **None of those fields are on a canonical record
today.** What's actually true:

- Phone is on Firebase Auth (an external system, not our Firestore).
  Moving it to `enrichments/people/items/{personId}` would mean *adding*
  a stored copy, not moving an existing field.
- CRM notes are already separated — at `users/{viewerUid}/crm/{handle}`
  instead of `enrichments/people/items/{personId}`. The split-to-the-right-
  namespace migration is a relocation, not a record-slim-down.
- CRM-merge state doesn't exist. Inventing the namespace is fine; we'd
  just be defining a new feature, not migrating one.

## 2. The unanswered design question — what is a `personId`?

The reply-notes split keyed `enrichments/replies/items/{replyId}` to
the canonical reply's id. The "person" surface has no canonical id to
borrow. The options:

### Option A: `personId = targetHandle` (string)

**For:** Matches the current CRM-notes scheme verbatim
(`users/{viewerUid}/crm/{handle}`). One key, easy to migrate.

**Against:** Handles can change (user renames). Today's
`POST /users/me/handle` endpoint (PR #446) updates the canonical
UserRecord but would leave orphan rows under the old handle in any
`enrichments/people/items/{oldHandle}` table. The reply-notes split
didn't have this problem because reply ids are immutable.

### Option B: `personId = ownerUid + ':' + targetHandle` (composite string)

**For:** Scopes by creator — Alice's notes about @bob and Charlie's
notes about @bob live in different docs. Matches today's per-viewer
isolation. Stable as long as the *target's* handle is stable (still has
Option A's rename problem, but the rename collisions are local to one
viewer).

**Against:** Same handle-rename brittleness as Option A. Awkward to
list "all enrichments about @bob across viewers" — that's a collection
group query with a startsWith filter, not natively supported.

### Option C: `personId = targetUid` (the replier's Firebase UID)

**For:** Immutable — survives handle renames. Matches how `EnrichedReplier`
is internally keyed in `feedService.calculateEnrichedRepliersFromPrompts`
(`repliersMap` uses `reply.author.id`). Aligns with the lexicon NSID
note about future DID-as-identity migration.

**Against:** Breaks the existing CRM-notes path. Existing `users/{viewer}/
crm/{handle}` data has to be re-keyed by uid — requires a handle→uid
lookup per row at migration time. Doable but non-trivial.

### Option D: `personId = (viewerUid, targetUid)` composite

**For:** Combines the per-viewer scoping of Option B with the immutability
of Option C. Probably the right long-term answer.

**Against:** Two-segment key needs a deterministic encoding (`alice:bob`,
or a hash). Mostly cosmetic.

**Recommendation:** **Option D**, encoded as `${viewerUid}_${targetUid}`.
Survives renames, preserves per-viewer isolation, scales to the future
case where the prompt author is querying their own people list (which
is the only access pattern today).

## 3. Open question — should phone numbers actually move into the enrichment?

Today: phone numbers are sourced live from Firebase Auth on every
`/api/v1/people` call. This is correct for security (only the creator
ever sees the phone, and only when explicitly requested) but bad for
latency — 100 repliers = 100 phone numbers = 1+ Firebase Auth batch
call per page load.

Three options:

1. **Don't store phone in the enrichment.** Keep sourcing from Firebase
   Auth. Punt the latency problem until it's measurable. Matches today.
2. **Cache phone in the enrichment.** First read populates
   `enrichments/people/items/{personId}.phoneNumber`; subsequent reads
   hit Firestore instead of Auth. Invalidate via a Cloud Function on
   `auth.user().onUpdate` (which doesn't exist as a 1st-gen trigger
   anymore; needs Eventarc).
3. **Mirror phone proactively.** `auth.user().onCreate` writes the
   phone into the enrichment at signup time. Always fresh; no cache
   invalidation needed except on delete.

**Recommendation:** **Option 1 (don't cache)** for the first iteration.
Phone enrichment latency hasn't been a complaint. Cross the
latency-bridge later if it becomes one. Avoids the cache-invalidation
question entirely.

## 4. What the enrichment doc *would* hold

If we did this, the shape would be:

```ts
export const PersonEnrichmentRecordSchema = z.object({
    id: z.string(),                       // ${viewerUid}_${targetUid}

    /** Per-viewer CRM notes about the target. Migrated from
     *  `users/{viewer}/crm/{handle}` via Option D re-keying. */
    notes: z.string().optional(),
    tags: z.array(z.string()).optional(),

    /** Identity-merge state — new feature, see § 5. Empty today. */
    mergedAlternateUids: z.array(z.string()).optional(),
    mergedAlternateHandles: z.array(z.string()).optional(),

    lastUpdated: FirestoreTimestampSchema.optional(),
});
```

Notable: no `phoneNumber` field (per § 3 recommendation), no derived
aggregates (`totalReplies` etc. stay computed).

## 5. Identity-merge — the actual new feature

This is the thing that *isn't* a migration. Today, if the same person
replies via @bob (handle) and via +1234567890 (anonymous phone), they
appear as two distinct entries in the People tab. Identity-merge would
let the creator say "these are the same person" and collapse them.

Storage shape:

```
enrichments/people/items/{ownerUid}_{primaryTargetUid} = {
    notes: "...",
    tags: [...],
    mergedAlternateUids: ["uid-of-anonymous-phone-replier-record"],
    mergedAlternateHandles: ["old-handle-before-rename"]
}
```

Read path: `feedService.calculateEnrichedRepliersFromPrompts` collapses
any `repliersMap` keys that appear in any `mergedAlternateUids` array
under the primary uid.

Write path: a new `POST /api/v1/people/:targetUid/merge` endpoint that
adds `alternateUid` to the enrichment. (Note the uid-not-handle in the
URL — supports Option D.)

This is the genuinely new work, and it's why the spec called this out
as a candidate for `apps/relationships/`. It's also the reason the
migration isn't urgent: there's no production demand for identity-merge
yet, so the enrichment namespace would just be a relocation of CRM
notes with no functional change.

## 6. Migration plan (if/when this happens)

1. **Schema** — add `PersonEnrichmentRecordSchema` to
   `packages/shared/types/records.ts` (mirrors `ReplyEnrichmentRecordSchema`).
2. **Service layer** — port `getCrmNotes` / `setCrmNotes` from the
   `crm-notes-store.ts` helper into a proper `PersonEnrichmentsService`
   in `packages/core/services/`. New dependencies-binding for the
   adapter pattern. Decision point: does this live in core-api still,
   or in a new `apps/relationships/`? Lean toward core-api initially; lift
   to apps/relationships/ when there's a second consumer beyond the people
   tab (e.g. mobile, embed widget).
3. **Re-key writes** — change the route from `POST /api/v1/people/:handle/notes`
   to `POST /api/v1/people/:targetUid/notes`. UI sends uid (already
   resolved client-side from the EnrichedReplier list). Old endpoint
   removed in same PR.
4. **Migration script** — `scripts/migrate-crm-notes-to-enrichments.ts`.
   For each `users/{viewerUid}/crm/{handle}` doc:
   - Look up `targetUid` by handle.
   - Write to `enrichments/people/items/{viewerUid}_{targetUid}`.
   - Delete the source doc only after the write succeeds.
   - Skip rows where handle lookup fails (logged as orphans).
5. **Firestore rules** — block direct client read/write of
   `enrichments/people/**` (same pattern as `enrichments/replies/**`).

Estimate: 1 PR for steps 1–3 + 5, separate one-shot script for step 4.
No new app needed yet.

## 7. Why this is deferred

Cross-referencing `specs/data-separation.md`:

- § 11 candidate #2: *"Lower priority until an relationships-service deployable
  is actually being planned."*
- § 13 open questions: *"When does [apps/relationships/] earn its own
  deployable? Probably when there's enough surface (phone-merge +
  email-merge + atproto-merge + creator-CRM-merge UI) to be tedious
  as part of apps/web."*

Today none of those merge surfaces have UI. So even if we ship the
namespace migration, the new schema would only carry the same `{ notes,
tags }` pair the existing helper already serves. The migration would
be pure plumbing.

**Concrete trigger to revisit:** the first time someone asks for
either (a) "mark @bob and +1234... as the same person" or (b)
cross-device CRM sync between dashboard and mobile. Until then,
`crm-notes-store.ts` is fine.

## 8. Decision

**Do not implement now.** Captured the design here so it doesn't have
to be re-discovered next time a future agent or contributor reads
`specs/data-separation.md` § 11 and walks into the same "wait,
what's a PersonRecord?" surprise I did.

The AI-enrichment split (canonical `ReplyRecord` → `enrichments/replies/
items/{id}`) is the real mechanical migration in the data-separation
backlog. That one *does* have a fat canonical record full of paid-tier
output to slim down — and it has identifier alignment (the reply id is
the same id used in the enrichment namespace). Tackle that next.

## 9. Mobile-redesign extensions (2026-06)

The mobile "phone + contacts replacement" rewrite ([`mobile-app.md`](./mobile-app.md))
turns this enrichment surface into the durable, cross-device home for a
self-grooming contacts CRM. Three additions sit on top of the
already-built service:

### 9.1 New CRM fields on `PersonEnrichmentRecord`

Add to `PersonEnrichmentRecordSchema`
([packages/shared/types/records.ts](../packages/shared/types/records.ts)),
all optional and per-viewer (keyed `${viewerUid}_${targetUid}`, Option D):

- `lifecycleStatus`: `'active' | 'dormant' | 'archived'` — the
  "anti-junk-drawer" lifecycle. `archived` = the **Attic** (hidden from
  the mobile main list, still FTS-searchable on-device). **Note:**
  *blocked* is **not** a lifecycle state — blocking is a
  `ScreeningRule { action: 'screen' }` in core-api (the behavioral truth
  telephony reads), so we don't carry two competing block flags.
- `cadenceDays`: `number` — desired days between contact.
- `lastInteractionTs`: timestamp — last meaningful interaction (seeded
  from resolved replies/calls; calendar/call-history backfill is
  deferred).
- `relationshipScore`: `number` — **backend-computed** decay score from
  `lastInteractionTs` vs. `cadenceDays`, so web + mobile show the same
  number. Compute-on-read initially, or a daily `functions` decay sweep
  if read-time cost shows up.

These mirror to the device's `crm_enrichment_mirror` table and edit
offline via the outbox (LWW per field on `updatedAt`).

### 9.2 Bulk list / delta endpoint

Today the service exposes only per-target `GET/POST /people/:targetUid/notes`
and `GET /people/merge-map`. The device needs to **pull every enrichment
for a viewer** efficiently to reconcile its mirror. Add a list/delta route
(e.g. `GET /people/enrichments?since=<ts>`) over the existing
prefix-range query on the composite doc id; domain logic in
`packages/hosted/services/person-enrichments.ts`, Firebase binding in
`apps/relationships/src/adapters/outbound/firebase/person-enrichments-dependencies.ts`.

### 9.3 Discovery directory (opt-in, hashed) + `importContacts`

A Bluesky/Signal-style **`HMAC(e164) → uid`** index of users who have
**opted in** — used to resolve a host's imported address book against
known VoxPop accounts and write a `tel:`→`uid:` link into the matched
person's existing `aliases` array.

- **Opt-in is its own consent**, enrolled at **phone verification on the
  public pages** — *separate* from call-forwarding setup. (Silent
  enrolment is the move that burned Bluesky/Facebook; don't.)
- **MVP hashing = transient server-side HMAC**: device sends normalized
  E.164 over TLS; the service hashes with a server-side pepper, matches,
  discards plaintext, persists only `HMAC` + uid. No plaintext at rest.
- **Hardening path = blind pairwise hashing (Argon2id)** so the server
  never sees plaintext — known upgrade, not MVP.
- RPC naming aligns with the people-lexicon plan: `importContacts`,
  `mergeContacts`, `removeData`.

The directory protects *the verified population's* numbers; the host's
own resolved contacts are the host's first-party data already (they own
the plaintext). The two are different layers, not a trade-off.
