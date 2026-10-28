-- ---------------------------------------------------------------------------
-- Clear every stored user email address.
-- ---------------------------------------------------------------------------
--
-- Sign-in is AT Protocol only (decided 2026-10-28): the user's PDS does
-- authentication, and Vox Pop keeps no email, password or second factor of its
-- own. The settings field that collected an address promised "account recovery",
-- and nothing ever sent to one. An address with no use is PII held for nothing,
-- so the stored ones go.
--
-- This clears the values and leaves the columns. Deploys apply migrations
-- before the new code ships, so dropping the columns here would break the
-- still-running old code's profile reads for that window. The code shipped with
-- this migration no longer reads or writes them; a later migration drops
-- `email_hash`, `email_ciphertext` and `users_email_hash_idx` once nothing
-- deployed refers to them (`docs/tech-debt.md`).
--
-- Organization invite and billing addresses are untouched: they belong to the
-- org container, not to a person's account.

UPDATE users
SET email_hash = NULL,
    email_ciphertext = NULL
WHERE email_hash IS NOT NULL OR email_ciphertext IS NOT NULL;
