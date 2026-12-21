-- ---------------------------------------------------------------------------
-- Atmosphere Groups Phase 6 Milestone 2 (`specs/organizations.md` § 5)
-- ---------------------------------------------------------------------------
--
-- Adds group-hosted remote-post metadata to `org_prompts`, reply attribution
-- in `org_remote_replies`, and a durable retry queue in `org_group_write_queue`
-- for replies received while an org's group session needs re-authorization.

-- Extend `org_prompts` with optional group-hosted remote-post metadata.
-- Rows for orgs without a connected Atmosphere Group keep these NULL.
ALTER TABLE org_prompts
    ADD COLUMN IF NOT EXISTS group_did       text,
    ADD COLUMN IF NOT EXISTS remote_uri      text,
    ADD COLUMN IF NOT EXISTS remote_cid      text,
    ADD COLUMN IF NOT EXISTS reply_space_uri text;

CREATE UNIQUE INDEX IF NOT EXISTS org_prompts_remote_uri_idx
    ON org_prompts (remote_uri)
    WHERE remote_uri IS NOT NULL;

-- ---------------------------------------------------------------------------
-- org_remote_replies — reply attribution for group-hosted reply spaces
-- ---------------------------------------------------------------------------
--
-- Antiphony remote posts carry no `authorId` or `viewer` state: Vox Pop owns
-- reply attribution, linking each pushed reply URI/rkey to the Vox Pop user
-- who recorded it (and their AT Protocol DID, when linked).
CREATE TABLE IF NOT EXISTS org_remote_replies (
    post_id        text        PRIMARY KEY,
    org_id         text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    prompt_post_id text        NOT NULL,
    group_did      text        NOT NULL,
    space_uri      text        NOT NULL,
    remote_uri     text        NOT NULL UNIQUE,
    remote_cid     text        NOT NULL,
    author_uid     text        NOT NULL,
    author_did     text,
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_remote_replies_prompt_created_idx
    ON org_remote_replies (prompt_post_id, created_at);

CREATE INDEX IF NOT EXISTS org_remote_replies_author_idx
    ON org_remote_replies (author_uid);

CREATE INDEX IF NOT EXISTS org_remote_replies_org_idx
    ON org_remote_replies (org_id);

-- ---------------------------------------------------------------------------
-- org_group_write_queue — queued writes while group session is unavailable
-- ---------------------------------------------------------------------------
--
-- Per `docs/atmosphere-groups-spike-2026-12.md`, demoting or removing the
-- approving admin breaks group-host writes (403/401). Incoming replies are
-- queued here instead of being lost, and drained once an admin re-authorizes
-- or verifies the group session.
CREATE TABLE IF NOT EXISTS org_group_write_queue (
    id             text        PRIMARY KEY,
    org_id         text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    prompt_post_id text        NOT NULL,
    kind           text        NOT NULL CHECK (kind IN ('reply')),
    payload        jsonb       NOT NULL,
    attempts       integer     NOT NULL DEFAULT 0,
    last_error     text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_group_write_queue_org_created_idx
    ON org_group_write_queue (org_id, created_at);
