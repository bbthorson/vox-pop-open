-- Migration 0029: the atproto handle is the public URL.
--
-- A creator's public pages move from `/@alice` (a Vox Pop handle derived at
-- sign-in) to `/@alice.bsky.social`, the atproto handle they already have
-- (specs/future/replier-atproto-identity.md § 7). The DID stays the key.
--
-- Two things make the lookup work:
--
-- 1. An index on the lower-cased handle, for `/@alice.bsky.social`. Not
--    unique: a stored handle is only as fresh as its owner's last sign-in, so
--    two rows can hold the same one for a while after it changes hands. The
--    read takes the most recently confirmed (`updated_at`, which
--    `refreshBlueskyHandle` bumps).
--
-- 2. `atproto_handle_aliases`, the handles a user used to have. Prompt links
--    get printed, texted and read out on air, so a handle change must not
--    break them. A current holder of a handle always wins over an alias of it.

CREATE INDEX IF NOT EXISTS users_bluesky_handle_lower_idx
    ON users (lower(bluesky_handle))
    WHERE bluesky_did IS NOT NULL;

CREATE TABLE IF NOT EXISTS atproto_handle_aliases (
    -- Lower-cased, like `handles.handle`.
    handle      text PRIMARY KEY,
    uid         text NOT NULL,
    retired_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS atproto_handle_aliases_uid_idx
    ON atproto_handle_aliases (uid);
