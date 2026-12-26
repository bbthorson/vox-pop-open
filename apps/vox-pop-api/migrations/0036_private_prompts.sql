-- Migration 0036: private prompts to one person (docs/decisions/private-prompts.md).
--
-- The recording itself is a post in its own space on Antiphony. These rows are
-- what decides who may hear it, so a prompt with no row here is readable by
-- nobody through Vox Pop.

CREATE TABLE IF NOT EXISTS private_prompts (
    post_id           text PRIMARY KEY,
    -- The prompt's space on Antiphony (`audio.voxpop.space.private/{space_skey}`).
    space_skey        text NOT NULL,
    -- The random part of the link the author shares.
    link_token        text NOT NULL UNIQUE,
    author_uid        text NOT NULL REFERENCES users (uid) ON DELETE CASCADE,
    -- Who it is for. A DID and not a uid: they may have no Vox Pop account yet,
    -- and a handle can change hands.
    recipient_did     text NOT NULL,
    -- The handle the author typed, kept only to show the author who they chose.
    recipient_handle  text,
    -- Whether the author allowed transcription, for both recordings.
    transcribe        boolean NOT NULL DEFAULT true,
    created_at        timestamptz NOT NULL DEFAULT now(),
    -- When an unopened prompt is deleted. Means nothing once `opened_at` is set.
    expires_at        timestamptz NOT NULL,
    opened_at         timestamptz,
    played_at         timestamptz,
    reply_post_id     text UNIQUE,
    replied_at        timestamptz,
    CHECK ((reply_post_id IS NULL) = (replied_at IS NULL))
);

-- The author's list, newest first.
CREATE INDEX IF NOT EXISTS idx_private_prompts_author
    ON private_prompts (author_uid, created_at DESC, post_id DESC);

-- Account erasure finds the prompts sent to a person.
CREATE INDEX IF NOT EXISTS idx_private_prompts_recipient
    ON private_prompts (recipient_did);

-- The hourly sweep.
CREATE INDEX IF NOT EXISTS idx_private_prompts_unopened
    ON private_prompts (expires_at)
    WHERE opened_at IS NULL;

-- A recipient refusing a sender. The sender is never told.
CREATE TABLE IF NOT EXISTS private_prompt_blocks (
    recipient_did  text NOT NULL,
    sender_uid     text NOT NULL REFERENCES users (uid) ON DELETE CASCADE,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (recipient_did, sender_uid)
);
