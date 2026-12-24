-- ---------------------------------------------------------------------------
-- Removals and leases in `org_group_write_queue` (`specs/organizations.md` § 5)
-- ---------------------------------------------------------------------------
--
-- `delete_reply`: a reply its author deleted (or an account erasure removed)
-- that must still come off the group host. A queued reply that is deleted is
-- turned into one of these in place, so the queue can never publish it.
--
-- `locked_until`: the run working on a row holds it until then, so two runs
-- (the hourly sweep, a re-authorization, a delete) never work on it at once.
ALTER TABLE org_group_write_queue
    ADD COLUMN IF NOT EXISTS locked_until timestamptz;

ALTER TABLE org_group_write_queue DROP CONSTRAINT IF EXISTS org_group_write_queue_kind_check;
ALTER TABLE org_group_write_queue
    ADD CONSTRAINT org_group_write_queue_kind_check CHECK (kind IN ('reply', 'delete_reply'));

-- Account erasure finds a person's queued replies by author.
CREATE INDEX IF NOT EXISTS org_group_write_queue_author_idx
    ON org_group_write_queue ((payload ->> 'authorUid'));
