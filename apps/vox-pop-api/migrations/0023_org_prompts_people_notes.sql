-- ---------------------------------------------------------------------------
-- Organizations, phases 1–4 (`specs/organizations.md` § 4, § 9)
-- ---------------------------------------------------------------------------
--
-- Three tables, all app state. Until phase 6 an org prompt is an ordinary
-- Antiphony post under Vox Pop's DID, authored by its creator; what makes it
-- the org's is the row in `org_prompts`. Antiphony never learns what an org is.

-- ---------------------------------------------------------------------------
-- org_prompts — the org → prompt index, and its reverse pointer
-- ---------------------------------------------------------------------------
--
-- `post_id` is the primary key, so a prompt belongs to at most one org and
-- "does this prompt belong to an org?" is one point read (the reply path asks
-- it for every reply). `(org_id, created_at, post_id)` pages an org's prompts
-- newest first with a keyset cursor.
--
-- `author_uid` is who created it from the org account: the byline. It is
-- copied from the create request rather than read back from Antiphony, so the
-- org's list can be paged without hydrating.
CREATE TABLE IF NOT EXISTS org_prompts (
    post_id    text        PRIMARY KEY,
    org_id     text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    author_uid text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_prompts_org_created_idx
    ON org_prompts (org_id, created_at DESC, post_id DESC);

-- ---------------------------------------------------------------------------
-- org_people — the org's shared audience rollup
-- ---------------------------------------------------------------------------
--
-- Beside `people` (the personal rollup), not merged into it: the two have
-- different readers. Written on the reply path when the reply's root prompt
-- is in `org_prompts`; the personal rollup is written as well, as before.
--
-- `member_counts` is `{ "<member uid>": <replies> }`: who on the team this
-- person has talked to, keyed by the prompt's author. A member who leaves
-- keeps their count here (§ 10, question 2).
CREATE TABLE IF NOT EXISTS org_people (
    org_id         text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    person_uid     text        NOT NULL,
    total_replies  integer     NOT NULL DEFAULT 0,
    first_reply_at timestamptz NOT NULL,
    last_reply_at  timestamptz NOT NULL,
    member_counts  jsonb       NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (org_id, person_uid)
);

CREATE INDEX IF NOT EXISTS org_people_org_last_reply_idx
    ON org_people (org_id, last_reply_at DESC);

-- ---------------------------------------------------------------------------
-- org_person_enrichments — notes and tags shared across the org
-- ---------------------------------------------------------------------------
--
-- The org-scoped twin of `person_enrichments` (§ 4, "Scoped person
-- enrichments"). A table of its own rather than an `org:` prefix in
-- `person_enrichments.viewer_uid`, which references `users`. Notes and tags
-- only: a person's display label and identity merges stay personal.
--
-- Last write wins, and `updated_by` says whose it was (§ 10, question 1).
CREATE TABLE IF NOT EXISTS org_person_enrichments (
    org_id       text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    target_uid   text        NOT NULL,
    notes        text,
    tags         text[],
    updated_by   text        NOT NULL,
    last_updated timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, target_uid)
);
