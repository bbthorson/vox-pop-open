-- ---------------------------------------------------------------------------
-- prompt_app_state — moderation (the operator console's takedown)
-- ---------------------------------------------------------------------------
--
-- `specs/admin-dashboard.md` § 8: takedown is an app-layer visibility flag, not
-- a delete. A hidden prompt is gone from every Vox Pop surface a stranger can
-- reach (the capture page, the embed, the OG card and oEmbed, the public
-- profile list) and refuses new replies. The Antiphony record is untouched, and
-- a published prompt may still be visible on the AT Protocol network.
--
-- ## Beside `status`, and deliberately not IN it
--
-- `status` ('live' | 'archived') belongs to the prompt's owner, who can flip it
-- back through `PATCH /prompts/:id/status`. An operator's takedown must not be
-- something the owner can undo, so it is its own column that only
-- `/admin/content/:postId/visibility` writes.
--
-- `moderation_hidden_at IS NOT NULL` is the flag. The reason and actor are kept
-- next to it for the console's list; the audit log (0009) is the history.
ALTER TABLE prompt_app_state
    ADD COLUMN IF NOT EXISTS moderation_hidden_at timestamptz,
    ADD COLUMN IF NOT EXISTS moderation_reason    text,
    ADD COLUMN IF NOT EXISTS moderation_by        text;

-- The console lists hidden prompts, newest first. Partial, because almost no
-- row will ever be in it.
CREATE INDEX IF NOT EXISTS prompt_app_state_moderation_hidden_idx
    ON prompt_app_state (moderation_hidden_at DESC)
    WHERE moderation_hidden_at IS NOT NULL;
