-- ---------------------------------------------------------------------------
-- users.phone_number / users.email → keyed blind index + AES-GCM ciphertext.
-- ---------------------------------------------------------------------------
--
-- Contact PII is no longer stored in plaintext (`docs/security-log.md`,
-- 2026-10-15; `specs/drafts/relationship-prompt-depth.md` § 11). Each value
-- becomes two columns written by `src/lib/pii-crypto.ts`:
--
--   phone_hash / email_hash              HMAC-SHA-256 under PII_BLIND_INDEX_KEY.
--                                        Lookups and the uniqueness invariant.
--   phone_ciphertext / email_ciphertext  AES-256-GCM under PII_ENCRYPTION_KEYS,
--                                        bound to the row's uid.
--
-- The keys live in Worker secrets, never here, so this migration cannot
-- re-encrypt existing values: it DROPS them. That was a deliberate choice
-- while the app had one user (its owner), who re-enters their own number and
-- email. Phone-only test identities lose their number; a later sign-in from
-- that number creates a new account rather than finding the old one.
--
-- The "one number, one identity" invariant moves from
-- `users_phone_number_key` to `users_phone_hash_key`. Email was never unique
-- and stays that way.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS phone_hash       text,
    ADD COLUMN IF NOT EXISTS phone_ciphertext text,
    ADD COLUMN IF NOT EXISTS email_hash       text,
    ADD COLUMN IF NOT EXISTS email_ciphertext text;

DROP INDEX IF EXISTS users_phone_number_key;
ALTER TABLE users DROP COLUMN IF EXISTS phone_number;
ALTER TABLE users DROP COLUMN IF EXISTS email;

CREATE UNIQUE INDEX IF NOT EXISTS users_phone_hash_key
    ON users (phone_hash) WHERE phone_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS users_email_hash_idx
    ON users (email_hash) WHERE email_hash IS NOT NULL;

-- Hash and ciphertext are written together or not at all.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_phone_sealed_pair;
ALTER TABLE users ADD CONSTRAINT users_phone_sealed_pair
    CHECK ((phone_hash IS NULL) = (phone_ciphertext IS NULL));
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_sealed_pair;
ALTER TABLE users ADD CONSTRAINT users_email_sealed_pair
    CHECK ((email_hash IS NULL) = (email_ciphertext IS NULL));
