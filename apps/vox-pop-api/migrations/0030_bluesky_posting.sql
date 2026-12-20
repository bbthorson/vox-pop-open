-- Migration 0030: Atmosphere / Bluesky posting (`specs/future/bluesky-posting.md`).
--
-- Two changes:
--
-- 1. `atproto_oauth_states.expires_at`: identity mode keeps OAuth sessions
--    only when a sign-in asks for an `extraScope` (such as posting). Those
--    sessions live for months (the PDS decides the real lifetime; the library
--    asks for 180 days), while in-flight state rows still live for 10 minutes.
--    Nullable so existing rows keep the original `created_at + 10 min` rule.
--
-- 2. `prompt_app_state` columns for the creator's Bluesky two-post thread:
--    the URIs/CIDs of post 1 (video) and post 2 (link-card reply), the DID
--    that posted them, when they were posted, and whether the public prompt
--    page displays Bluesky replies (`bluesky_show_replies`).

ALTER TABLE atproto_oauth_states
    ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE prompt_app_state
    ADD COLUMN IF NOT EXISTS bluesky_post_uri     text,
    ADD COLUMN IF NOT EXISTS bluesky_post_cid     text,
    ADD COLUMN IF NOT EXISTS bluesky_reply_uri    text,
    ADD COLUMN IF NOT EXISTS bluesky_reply_cid    text,
    ADD COLUMN IF NOT EXISTS bluesky_post_did     text,
    ADD COLUMN IF NOT EXISTS bluesky_posted_at    timestamptz,
    ADD COLUMN IF NOT EXISTS bluesky_show_replies boolean NOT NULL DEFAULT true;
