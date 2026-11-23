-- ---------------------------------------------------------------------------
-- Drop the emptied users.email_* columns.
-- ---------------------------------------------------------------------------
--
-- Migration 0016 (`0016_users_clear_email.sql`) cleared every stored user email
-- address and shipped code that no longer reads or writes `email_hash` or
-- `email_ciphertext`. With that deploy live, drop the index, check constraint,
-- and columns (`docs/tech-debt.md` § Drop the emptied `users.email_*` columns).
--
-- Organization invite addresses (`organization_invites.email`) are untouched.

DROP INDEX IF EXISTS users_email_hash_idx;

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_email_sealed_pair,
    DROP COLUMN IF EXISTS email_hash,
    DROP COLUMN IF EXISTS email_ciphertext;
