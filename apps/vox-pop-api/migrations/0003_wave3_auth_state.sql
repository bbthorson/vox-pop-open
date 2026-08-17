-- 0003 — Wave 3: auth state.
--
-- `specs/future/cloudflare-migration.md` § 6, Wave 3. The tables behind
-- `adapters/outbound/postgres/`: refresh-tokens, atproto-oauth-store.
--
-- Conventions are 0001's: `uid` is `text` holding a Firebase uid, snake_case
-- columns mapped at each adapter's own boundary, Zod stays the validation
-- boundary rather than becoming the DDL.
--
-- ## This wave is different from 1 and 2, and the difference is the point
--
-- Waves 1 and 2 moved app data. This moves **credentials**. Two consequences
-- run through everything below:
--
-- 1. **Three of these four tables are TTL'd**, and Postgres has no equivalent
--    of a Firestore TTL policy. § 11 calls an unbounded session table this
--    migration's quietest failure mode. The sweep ships in this same change —
--    `lib/ttl-sweep.ts` and `POST /api/v1/system/ttl/sweep`.
--
-- 2. **Expiry is enforced on read, not by the sweep.** That is already true of
--    the Firestore versions and it must stay true: the sweep is garbage
--    collection, never correctness. A lagging or failed sweep must not be able
--    to extend anything's life, which is why every read below re-checks the
--    clock even though a swept table would not hold the row.
--
-- ## No backfill for three of the four — see `scripts/backfill-wave3.ts`
--
-- Refresh tokens, OAuth states and handoff codes are **not** copied. They are
-- short-lived credentials whose worst case on loss is "log in again", and
-- copying live credentials between two stores is risk bought for nothing.
-- `atproto_oauth_sessions` *is* copied: it carries no TTL, and losing one means
-- re-authorizing against a PDS rather than just re-entering an app.

-- ---------------------------------------------------------------------------
-- refresh_tokens — rotation with reuse detection.
-- ---------------------------------------------------------------------------
--
-- Firestore `web_refresh_tokens/{sha256(token)}`. The key stays the digest and
-- never the token, so a database dump or a console screenshot leaks nothing
-- usable — the same property the Firestore doc id had, for the same reason.
--
-- **Consumed rows are kept, not deleted.** They are precisely the evidence
-- reuse detection runs on: a token presented after it was spent is either a
-- thief using a copy or a client replaying one, and the row is how we can tell
-- it was spent at all. They leave via `expires_at` and the sweep, not via
-- redemption.
CREATE TABLE IF NOT EXISTS refresh_tokens (
    token_hash   text PRIMARY KEY,
    uid          text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- One login. Starts at sign-in, ends at sign-out, expiry, or theft.
    family_id    text NOT NULL,
    -- 'creator' | 'responder'. No CHECK, matching `prompt_app_state.status`:
    -- the read validates and treats an unrecognised value as *invalid* rather
    -- than defaulting, which is the behaviour that must not become a rejected
    -- write. Note this is a privilege boundary — see the adapter header on why
    -- it is stored rather than re-derived at rotation.
    audience     text NOT NULL,
    -- The family's lifetime, fixed at login. Stored so a rotation cannot
    -- silently shorten a 30-day native family to the browser's 5 — the
    -- rotating client does not get a vote.
    ttl_seconds  integer NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    -- NULL = unspent. Set once, on first redemption; the grace window is
    -- measured from that first stamp so racing retries cannot walk it forward.
    consumed_at  timestamptz
);

-- Revoking a family is `WHERE family_id = $1`, on both sign-out and reuse
-- detection. In Firestore this was a `where` query feeding a 400-document
-- batched delete, because a family accumulates a row per rotation — roughly one
-- per 15 minutes of active use. Here it is one `DELETE` and the batching
-- disappears.
CREATE INDEX IF NOT EXISTS refresh_tokens_family_idx ON refresh_tokens (family_id);

-- The sweep: `DELETE FROM refresh_tokens WHERE expires_at < now()`.
CREATE INDEX IF NOT EXISTS refresh_tokens_expires_idx ON refresh_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- atproto_oauth_states — 10-minute crypto material for an in-flight OAuth.
-- ---------------------------------------------------------------------------
--
-- Firestore `atproto_oauth_states/{key}`, key = the OAuth state token.
--
-- `state` is `jsonb` and **opaque by contract** — its shape is owned by
-- `@atproto/oauth-client-node` and may change with a library upgrade, so it
-- round-trips untouched. That is the same test `connector_configs.settings`
-- passes: this service has promised not to understand the value.
--
-- jsonb rather than text is safe here specifically because Firestore already
-- stored it as a map, so the library has always tolerated key reordering; jsonb
-- normalizes the same way. If a future value ever needs byte-exact round
-- tripping, that is the reason to revisit — not aesthetics.
CREATE TABLE IF NOT EXISTS atproto_oauth_states (
    key        text PRIMARY KEY,
    state      jsonb       NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The sweep, and the read's own expiry check, both order on this.
CREATE INDEX IF NOT EXISTS atproto_oauth_states_created_idx ON atproto_oauth_states (created_at);

-- ---------------------------------------------------------------------------
-- atproto_oauth_sessions — long-lived DPoP sessions. NO TTL.
-- ---------------------------------------------------------------------------
--
-- Firestore `atproto_oauth_sessions/{did}`. The one table in this migration the
-- sweep must not touch: unlike the state store's 10-minute material, these are
-- long-lived and the OAuth client refreshes them on demand. A row leaves when
-- the user disconnects their identity, and only then.
--
-- Getting this wrong by sweeping it "for symmetry" would sign every Bluesky
-- user out on a schedule, so the absence of an `expires_at` column here is
-- load-bearing rather than an omission.
--
-- `ciphertext` is opaque and stays that way: apps/web encrypts with
-- `SESSION_ENCRYPTION_KEY` (AES-256-GCM) before writing, so this store has
-- never seen plaintext and never holds the key. Postgres does not change that.
CREATE TABLE IF NOT EXISTS atproto_oauth_sessions (
    -- The user's AT Proto DID.
    key        text PRIMARY KEY,
    ciphertext text        NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- atproto_handoff_codes — 120-second, single-use mobile sign-in handoff.
-- ---------------------------------------------------------------------------
--
-- Firestore `atproto_handoff_codes/{code}`. Single-use is the entire security
-- property, which in Firestore needed a transaction so two concurrent
-- redemptions could not both observe the doc and both return the token. Here it
-- is `DELETE … RETURNING`, which is atomic in one statement — § 5 predicted
-- this and it holds.
--
-- ## The two `*_expires_at` columns are `text`, deliberately
--
-- Everything else in these migrations stores a timestamp as `timestamptz`.
-- These two do not, because `HandoffEntry` declares them as `string` and hands
-- them to apps/mobile verbatim. They are ISO-8601 strings produced by the JWT
-- minting path, and a `timestamptz` round trip would reformat them —
-- `2026-08-17T10:00:00.000Z` comes back as `2026-08-17 10:00:00+00`, a
-- different string in a payload the device parses.
--
-- So this is not a column type waiting to be tidied up. Changing it silently
-- changes a wire value, and the failure lands on a phone rather than here.
CREATE TABLE IF NOT EXISTS atproto_handoff_codes (
    code               text PRIMARY KEY,
    uid                text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- PKCE-style secret held by the app that started the flow. Compared in
    -- constant time by the adapter; a mismatch does NOT burn the row, because
    -- that would let a scheme-hijacker deny the legitimate app its sign-in.
    verifier           text NOT NULL,
    access_token       text NOT NULL,
    access_expires_at  text NOT NULL,
    refresh_token      text NOT NULL,
    refresh_expires_at text NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS atproto_handoff_codes_created_idx ON atproto_handoff_codes (created_at);
