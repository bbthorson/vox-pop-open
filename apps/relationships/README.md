# @vox-pop/relationships

> **Tier-2 service (closed source).** Owns **per-viewer people enrichment** —
> CRM notes/tags and identity-merge over canonical people, stored at
> `enrichments/people/items/{viewerUid}_{targetUid}`. Hono on Firebase App
> Hosting, modeled on `apps/core-api/`.

## What it owns

- `GET  /people/:targetUid/notes` — the viewer's notes/tags about a person.
- `POST /people/:targetUid/notes` — merge-write notes/tags.
- `POST /people/:targetUid/merge` — declare another identity the same person.
- `GET  /people/merge-map` — the viewer's `primaryUid → aliases[]` map, for the
  client-side People-list collapse.

All routes require a Firebase bearer (ID token or session cookie), verified
locally via firebase-admin (`src/lib/auth/session-verifier.ts`).

## Why a separate deployable

People enrichment is tier-2 (proprietary per-viewer relationship state — CRM
notes/tags + identity-merge) per `specs/data-separation.md` § 5. Extracted now
— while there are ~zero live consumers — so the boundary is established
greenfield rather than migrated later. The dashboard composes the People view
client-side from core-api's canonical reads + this service's enrichment/merge
data; **core-api stays ignorant of it** (tier-1 must not depend on tier-2).

The storage-agnostic domain logic lives in `@vox-pop/hosted`
(`PersonEnrichmentsService`); this app provides the Firebase binding + HTTP
surface. See `specs/people-enrichment-split.md` and
`specs/people-lexicon-prior-art.md` (§ 11 — vCard alignment).

## Local dev

```bash
PORT=8082 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/relationships
```

Runs on :8082 locally (core-api owns :8090). Set `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL`
in apps/web to point at it.

## Deploy (manual, one-time)

1. Create an App Hosting backend in Firebase: source dir `apps/relationships`,
   branch `master`, service account with Firestore access.
2. The `ADMIN_SERVICE_ACCOUNT_JSON` + `NEXT_PUBLIC_FIREBASE_PROJECT_ID` secrets
   already exist (shared). No new secrets needed.
3. Set `NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` (apps/web) + add this origin to its CORS.
