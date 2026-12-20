-- Migration 0028: content reports (docs/moderation.md).
--
-- A report is anyone, signed in or not, telling the operators that something
-- public on Vox Pop should not be there. Prompts only for now: replies are
-- private to the prompt's owner, who has screening for them.
--
-- Anonymous by design: no reporter uid, IP or contact is stored. The route's
-- per-client rate limit is the abuse control, and the per-subject cap in
-- `content-reports.ts` keeps one subject from growing without bound.
--
-- A report is never deleted when it is handled, only resolved: the queue reads
-- open rows, and the closed ones are the record of what was reported and what
-- was done about it (the audit log holds who did it and why).

CREATE TABLE IF NOT EXISTS content_reports (
    id            text PRIMARY KEY,
    subject_type  text NOT NULL CHECK (subject_type IN ('prompt')),
    subject_id    text NOT NULL,
    -- atproto's com.atproto.moderation.defs reasons, without the `reason` prefix.
    reason        text NOT NULL
                  CHECK (reason IN ('spam', 'violation', 'misleading', 'sexual', 'rude', 'other')),
    details       text CHECK (details IS NULL OR length(details) <= 1000),
    created_at    timestamptz NOT NULL DEFAULT now(),
    resolved_at   timestamptz,
    resolution    text CHECK (resolution IN ('hide', 'dismiss')),
    -- The operator's DID, as `prompt_app_state.moderation_by` keeps it.
    resolved_by   text,
    CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);

-- The queue: open reports grouped by subject, oldest first.
CREATE INDEX IF NOT EXISTS idx_content_reports_open
    ON content_reports (subject_type, subject_id, created_at)
    WHERE resolved_at IS NULL;
