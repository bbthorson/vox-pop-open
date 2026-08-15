import {
    firebasePendingUploadStore,
    firebaseStagedAudioStore,
} from '../../adapters/outbound/firebase/pending-upload-store.js';
import { firebaseIdempotencyStore } from '../../adapters/outbound/firebase/idempotency-store.js';
import type { PendingUploadStore, StagedAudioStore } from './pending-uploads.js';
import type { IdempotencyStore } from './idempotency.js';

/**
 * The bindings in use — one per port in this directory.
 *
 * Same idea as `lib/identity/adapters.ts`: thin on purpose, and the point is
 * that the choice of implementation is *stated* somewhere rather than implied
 * by whichever module happened to import which. This is the file you edit to
 * change a backend.
 *
 * | Port | Binding today | Where it's headed |
 * | :-- | :-- | :-- |
 * | `PendingUploadStore` | Firestore `pending_uploads` | Workers KV — native per-key TTL |
 * | `StagedAudioStore` | Cloud Storage `pending/…` | R2 |
 * | `IdempotencyStore` | Firestore `idempotency_keys` | Postgres, or a Durable Object |
 *
 * The right-hand column is `specs/future/cloudflare-migration.md` § 5's
 * expectation, not a commitment — both rows were **unplanned** there until the
 * § 2 audit found them calling `getAdminDb` from `lib/`, which is what this
 * seam fixes. Phase C picks per store; nothing above these lines changes when
 * it does.
 *
 * ## Where the Postgres bindings go
 *
 * The Neon driver and its connection config landed ahead of Wave 1 and live in
 * [`lib/neon.ts`](../neon.ts) — the Postgres counterpart to `lib/firebase-admin.ts`,
 * and like it, a bootstrap rather than a binding. Postgres implementations go in
 * `adapters/outbound/postgres/`, mirroring `adapters/outbound/firebase/`, and get
 * their handle from `getSql()` (or `getPool()` where a transaction has to be
 * interactive).
 *
 * Swapping a store is then a one-line edit *in this file*: import the postgres
 * binding instead of the firebase one. That is the whole point of the seam, and
 * it is why no route handler, service, or schema changes when Phase C runs.
 */

/** Firestore rows for parked recordings. 10-minute TTL, enforced on read. */
export const pendingUploadStore: PendingUploadStore = firebasePendingUploadStore;

/**
 * Cloud Storage objects for the parked bytes.
 *
 * NOT the BFF's only Storage use, as this comment claimed until 2026-08-15:
 * `adapters/inbound/rest/users-avatar.ts` writes `avatars/…` through
 * `getAdminStorage().bucket()` directly, with no port. It is the harder of the
 * two to migrate — its objects are public and their absolute URLs are persisted
 * into `users/{uid}.avatarUrl`, so moving that bucket rewrites rows rather than
 * copying keys. See `specs/future/cloudflare-migration.md` § 8.3.
 */
export const stagedAudioStore: StagedAudioStore = firebaseStagedAudioStore;

/** Firestore-backed Idempotency-Key claims. 24-hour TTL. */
export const idempotencyStore: IdempotencyStore = firebaseIdempotencyStore;
