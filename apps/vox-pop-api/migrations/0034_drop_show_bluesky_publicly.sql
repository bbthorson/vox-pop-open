-- ---------------------------------------------------------------------------
-- Drop unused `show_bluesky_publicly` column (`replier-atproto-identity.md` § 7)
-- ---------------------------------------------------------------------------
--
-- Linked AT Protocol identities became always-public on 2026-12-20; the column
-- was kept unread briefly so the change could be reverted. Cleanup removes it.
ALTER TABLE users DROP COLUMN IF EXISTS show_bluesky_publicly;
