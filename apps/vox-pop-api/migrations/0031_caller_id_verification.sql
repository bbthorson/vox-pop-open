-- Migration 0031: caller-ID verification & post-call SMS confirmation
-- (`specs/future/atproto-first-replies.md`).
--
-- 1. `users.phone_verified`: existing rows and web OTP sign-ins are true.
--    An inbound phone call whose carrier did not provide STIR/SHAKEN A
--    attestation lands on a separate row with `phone_verified = false`,
--    keyed by the same `phone_hash`. Replacing `users_phone_hash_key` with
--    `users_phone_hash_verified_key` allows at most one verified owner AND
--    at most one unverified caller record per number.
-- 2. `users.merged_into_uid`: records when an unverified caller row is folded
--    into a verified account.
-- 3. `sms_opt_outs`: STOP opt-out list keyed by `phone_hash` (never plaintext).
-- 4. `caller_verifications`: single-use post-call confirmation tokens sent via
--    transactional SMS.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS phone_verified  boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS merged_into_uid text;

DROP INDEX IF EXISTS users_phone_hash_key;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_hash_verified_key
    ON users (phone_hash, phone_verified)
    WHERE phone_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS sms_opt_outs (
    phone_hash   text        PRIMARY KEY,
    opted_out_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS caller_verifications (
    token          text        PRIMARY KEY,
    phone_hash     text        NOT NULL,
    unverified_uid text        NOT NULL,
    prompt_post_id text        NOT NULL,
    creator_handle text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,
    verified_at    timestamptz
);

CREATE INDEX IF NOT EXISTS caller_verifications_phone_hash_idx
    ON caller_verifications (phone_hash, created_at DESC);
