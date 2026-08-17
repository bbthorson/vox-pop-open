-- 0006 — Phase 4: the three stores that were never in a wave.
--
-- `specs/future/cloudflare-migration.md` § 5's last three rows:
-- `rate_limits`, `pending_uploads`, `idempotency_keys`. Waves 1–4 moved the
-- adapters; these three were grouped separately because § 5 expected them to
-- land on Cloudflare primitives rather than Neon.
--
-- Conventions are 0001's: snake_case columns mapped at each adapter's own
-- boundary, Zod stays the validation boundary rather than becoming the DDL.
--
-- ## Why these are in Postgres after all
--
-- § 5 named a Durable Object for `rate_limits` and Workers KV for
-- `pending_uploads`, and § 11 is pointed about the first: "a write per request
-- against the primary is a self-inflicted outage".
--
-- The obstacle is ordering, not disagreement. Both of those are **workerd
-- primitives**, and the BFF is still on Cloud Run — Phase D moves it. A KV
-- namespace is at least reachable over the Cloudflare REST API; a Durable
-- Object is addressable only from inside a Worker, so using one from Cloud Run
-- means standing up a fronting Worker and paying an extra network hop on every
-- rate-limited request. Meanwhile the clean break (which needs these three off
-- Firebase, because it deletes `firebase-admin`) sits *between* this work and
-- the Worker move. Four needs six; six needs five; five needs four.
--
-- Postgres breaks the cycle, and the seam is what makes that cheap rather than
-- a decision to regret:
--
--   - `PendingUploadStore` and `IdempotencyStore` already had ports **and
--     executable contracts** (`lib/ports/*.contract.ts`). A later swap to KV or
--     a DO inherits every expectation those pin.
--   - `rate_limits` had no seam at all — `middleware/rate-limit.ts` called
--     `getAdminDb()` directly, which is the §2 smell that put `pending_uploads`
--     and `idempotency_keys` behind ports in the first place. Phase 4 adds that
--     port. The Durable Object then becomes a third binding rather than a
--     rewrite, and § 11's objection is answered where it belongs — in a binding
--     — instead of by leaving the last Firestore dependency in place.
--
-- § 11's concern is real at scale and does not bite here: one production user,
-- and the busiest preset is 60 reads/minute. Revisit it at Phase D, where the
-- DO is native and free.
--
-- ## All three are TTL'd, so the sweep ships in this same change
--
-- § 11 calls that non-negotiable, and 0003 established the rule: **expiry is
-- enforced on read, never by the sweep.** Every read below re-checks the clock,
-- so a lagging or wedged sweep costs disk and never correctness. The sweep is
-- `lib/ttl-sweep.ts`, which gains three tables.

-- ---------------------------------------------------------------------------
-- rate_limits — a counter per (bucket, client) per window.
-- ---------------------------------------------------------------------------
--
-- Firestore `rate_limits/{key}`, key = `ratelimit_<bucket>_<ip>`. The key stays
-- exactly that string, composed by the caller: `packages/bff-client/rate-limit.ts`
-- builds the same key on apps/web's side and posts it to
-- `/system/rate-limit/check`, so the two surfaces share buckets. Splitting the
-- key into columns here would put that shared format in two places and let them
-- drift — which § 5's own note about the shared collection already warns about.
--
-- ## The whole check is one statement
--
-- Firestore needed a read-modify-write transaction: read the doc, decide
-- whether the window lapsed, then set or increment. That transaction is what
-- produced the ABORTED contention the middleware has to classify and fail
-- closed on. An `INSERT … ON CONFLICT DO UPDATE` with the window test in the
-- `SET` list does all three in one round trip, so the contention it was
-- defending against mostly stops existing.
--
-- ## `count` keeps rising past the limit, unlike the Firestore version
--
-- That version skipped the write once `count >= limit`, so the counter capped.
-- That was a cost optimisation — a Firestore write it did not have to pay for —
-- not a semantic. Here the row is already being written, so capping would need
-- a third `CASE` arm and would make "was this allowed" unreadable at exactly
-- the boundary. Growth is bounded by the window resetting, and how hard a
-- blocked client is still hammering is useful rather than harmful.
CREATE TABLE IF NOT EXISTS rate_limits (
    -- `ratelimit_<bucket>_<ip>`. Opaque here on purpose; see above.
    key        text PRIMARY KEY,
    count      integer     NOT NULL,
    -- When the current window closes and the counter restarts.
    reset_at   timestamptz NOT NULL,
    -- One hour after the window closes — a buffer for in-flight requests,
    -- carried over from the Firestore TTL field this replaces. The sweep reads
    -- this, never `reset_at`: a lapsed window is *reusable*, not collectable.
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limits_expires_idx ON rate_limits (expires_at);

-- ---------------------------------------------------------------------------
-- pending_uploads — the anonymous parked-recording holding area. 10-minute TTL.
-- ---------------------------------------------------------------------------
--
-- Firestore `pending_uploads/{id}`. Written once at stage time, read once at
-- bind time, deleted immediately after; there is no update path, which is why
-- the port has no update method.
--
-- **No foreign key, and not for Wave 4's reasons.** These rows are anonymous by
-- construction — a visitor recording a reply before they have any identity at
-- all. There is no uid to reference. `ip_hash` is the only thing tying a row to
-- a person, and it is a truncated digest precisely so it cannot.
--
-- The columns mirror `PendingUploadRecord` one for one. `expires_at` is NOT
-- NULL where the Firestore version tolerated its absence by reading the row as
-- gone: the port says a record whose expiry cannot be recovered must read as
-- absent, and a NOT NULL column means that shape can no longer be written. The
-- adapter keeps the defensive read anyway — a legacy row can still arrive
-- through a restored backup, and inventing an expiry turns an expired recording
-- into a bindable one.
CREATE TABLE IF NOT EXISTS pending_uploads (
    id             text PRIMARY KEY,
    -- Key of the parked bytes in the `StagedAudioStore` (GCS today, R2 next).
    storage_path   text        NOT NULL,
    mime_type      text        NOT NULL,
    -- bigint, not integer: an audio upload is bounded by policy rather than by
    -- this column, and 2GB is not a bound worth encoding in a schema.
    size_bytes     bigint      NOT NULL,
    -- The Antiphony post the reply will hang off. Rebinding elsewhere is
    -- refused by `resolvePendingUpload`, which is why the row carries it.
    parent_post_id text        NOT NULL,
    -- Truncated SHA-256 of the client IP — abuse forensics, no raw addresses.
    ip_hash        text        NOT NULL,
    expires_at     timestamptz NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pending_uploads_expires_idx ON pending_uploads (expires_at);

-- ---------------------------------------------------------------------------
-- idempotency_keys — one claim per (caller, key). 24-hour TTL.
-- ---------------------------------------------------------------------------
--
-- Firestore `idempotency_keys/{uid}_{keyHash}`. The concatenated doc id *was* a
-- composite key spelled as a string; here it is one — the same move
-- `person_enrichments` made in 0002, and it retires the same class of
-- separator bug.
--
-- ## The claim is why this port exists, and Postgres makes it one statement
--
-- The port names `claim` rather than `get`/`set` because the operation that
-- matters is deciding, atomically against every other request holding the same
-- key, whether this caller proceeds, waits, or replays. Firestore did it with a
-- read-modify-write transaction. `INSERT … ON CONFLICT DO NOTHING RETURNING` is
-- the same decision in one round trip — § 5 predicted this and it holds.
--
-- ## No foreign key on `uid`, and this one would have been a live bug
--
-- `uid` looks exactly like every column 0005 constrained, and constraining it
-- would break voicemail. `POST /api/v1/system/replies` namespaces its claim by
-- the *resolved caller*, and telephony resolves a caller who withholds caller
-- ID to the shared `guest_sip` literal (`ANONYMOUS_REPLIER_UID`), which by
-- design has no `users` row — the same reason `people.person_uid` has no FK.
-- So an FK here would 500 every anonymous voicemail at the idempotency check,
-- before the reply was ever created.
--
-- The second reason is the port itself: `lib/ports/idempotency.contract.ts` is
-- the definition of correct behaviour for *any* backend, and it uses bare uids
-- like `user-a`. A binding that needs a users table to satisfy the contract is
-- a binding that has quietly narrowed the port.
CREATE TABLE IF NOT EXISTS idempotency_keys (
    uid        text NOT NULL,
    -- SHA-256 of the client's `Idempotency-Key` header. The raw header never
    -- reaches storage: hashing bounds the length and keeps a client-supplied
    -- string out of the key space entirely.
    key_hash   text NOT NULL,
    -- 'processing' | 'completed'. Unconstrained, matching every other status
    -- column in these migrations: the read maps an unrecognised value to a
    -- tolerant outcome (`claimed`) rather than throwing, and a CHECK would turn
    -- that into a rejected write.
    status     text NOT NULL,
    -- The API envelope to replay verbatim. NULL until `complete`.
    response   jsonb,
    -- When the claim was taken. **Both** of the port's clocks are measured from
    -- here — the 24h TTL and the 15m processing timeout — which is why
    -- `complete` deliberately does not move it. Completing must not extend how
    -- long a response stays replayable.
    claimed_at timestamptz NOT NULL DEFAULT now(),
    -- Storage-level expiry for the sweep only, and deliberately a *different*
    -- clock from the replay window: `complete` pushes this out so the collector
    -- cannot take a record whose window is still open, without lengthening that
    -- window. Preserved from the pre-seam implementation.
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (uid, key_hash)
);

CREATE INDEX IF NOT EXISTS idempotency_keys_expires_idx ON idempotency_keys (expires_at);
