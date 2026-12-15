-- ---------------------------------------------------------------------------
-- Organizations, phase 5 (`specs/organizations.md` § 3, § 4, decided 2026-12-15)
-- ---------------------------------------------------------------------------
--
-- Reply access to an org prompt is the org's: every member hears every org
-- prompt's replies, so there is no per-prompt access table. What is per
-- member is what they follow, and what is per org is whether its members may
-- unlist its prompts.

-- ---------------------------------------------------------------------------
-- org_prompt_follows — a member following a teammate's org prompt
-- ---------------------------------------------------------------------------
--
-- Slack's "join a public channel": the prompt shows under the member's "Mine
-- and followed", and its new replies notify them. Following grants nothing:
-- hearing is membership. Cascades with the prompt's index row. A follow left
-- behind by someone who has since left the org is ignored by every reader
-- (they join on membership), not deleted, so rejoining restores it.
CREATE TABLE IF NOT EXISTS org_prompt_follows (
    post_id    text        NOT NULL REFERENCES org_prompts (post_id) ON DELETE CASCADE,
    uid        text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, uid)
);

CREATE INDEX IF NOT EXISTS org_prompt_follows_uid_idx ON org_prompt_follows (uid);

-- ---------------------------------------------------------------------------
-- org_settings — the org's own switches
-- ---------------------------------------------------------------------------
--
-- A table of its own rather than columns on `organizations`, so the org
-- record, its codecs and every statement that reads it keep their shape. A
-- missing row is every default.
--
-- `allow_member_unlisting`: whether an org prompt may be unlisted at all
-- (§ 3, "Unlisting org prompts"). Off by default; owners and admins change it.
CREATE TABLE IF NOT EXISTS org_settings (
    org_id                 text        PRIMARY KEY REFERENCES organizations (id) ON DELETE CASCADE,
    allow_member_unlisting boolean     NOT NULL DEFAULT false,
    updated_by             text        NOT NULL,
    updated_at             timestamptz NOT NULL DEFAULT now()
);
