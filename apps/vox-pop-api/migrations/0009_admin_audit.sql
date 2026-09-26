-- ---------------------------------------------------------------------------
-- admin_audit — the operator console's audit log
-- ---------------------------------------------------------------------------
--
-- `specs/admin-dashboard.md` § 7. Every mutation on `/api/v1/admin/*` writes
-- one row here, and a failed write fails the action: an unattributable admin
-- mutation is worse than a mutation that did not happen.
--
-- ## Two writes per action, and why only one of them is an INSERT
--
-- The row is inserted BEFORE the action runs, with `result` NULL, and the
-- result is filled in afterwards. Inserting first is what makes "a failed audit
-- write fails the action" true for actions that cannot be undone — an
-- enrichment sweep that has already spent Gemini calls cannot be taken back
-- because the log was down. Inserting after would leave that choice as "act
-- unaudited, or lie about having failed".
--
-- A row whose `result` is still NULL therefore reads as "the action was started
-- and its outcome was never recorded" — the process died, or the fill failed —
-- which is the truth, and the console renders it that way.
--
-- ## Append-only, enforced here rather than by convention
--
-- The spec says no update or delete path may exist. The one UPDATE the
-- two-write shape needs is allowed by the trigger below and nothing else is:
-- `result` may go from NULL to a value exactly once, and every other column is
-- frozen at insert. DELETE is refused outright. (TRUNCATE does not fire row
-- triggers, which is what lets the test harness reset between cases; nothing in
-- the service issues one.)
CREATE TABLE IF NOT EXISTS admin_audit (
    id           bigserial   PRIMARY KEY,
    -- The acting admin's verified DID — the identity, not a uid. A
    -- master-account DID here is legible as a break-glass action (§ 3.4).
    actor_did    text        NOT NULL,
    -- Dotted verb: 'ops.sweep', 'ops.reenrich', 'user.disable', …
    action       text        NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
    target_type  text        NOT NULL CHECK (target_type IN ('user', 'post', 'system')),
    target_id    text        NOT NULL CHECK (length(target_id) <= 256),
    -- Operator-typed justification. Required on every mutation (§ 9).
    reason       text        NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    -- For joining to the Worker's logs.
    request_id   text        NOT NULL,
    -- The action's inputs (sweep limit, force flag). Separate from `result` so
    -- that what was asked for is recorded even when the outcome never is.
    params       jsonb,
    -- Result summary — sweep counts, previous/next value. NULL until filled.
    result       jsonb,
    created_at   timestamptz NOT NULL DEFAULT now()
);

-- The Audit screen reads newest-first and pages by id; this serves both.
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit (created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION admin_audit_append_only() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'admin_audit is append-only';
    END IF;
    IF OLD.result IS NOT NULL
        OR NEW.result IS NULL
        OR (NEW.id, NEW.actor_did, NEW.action, NEW.target_type, NEW.target_id,
            NEW.reason, NEW.request_id, NEW.params, NEW.created_at)
           IS DISTINCT FROM
           (OLD.id, OLD.actor_did, OLD.action, OLD.target_type, OLD.target_id,
            OLD.reason, OLD.request_id, OLD.params, OLD.created_at)
    THEN
        RAISE EXCEPTION 'admin_audit is append-only: only a NULL result may be filled, once';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS admin_audit_append_only ON admin_audit;
CREATE TRIGGER admin_audit_append_only
    BEFORE UPDATE OR DELETE ON admin_audit
    FOR EACH ROW EXECUTE FUNCTION admin_audit_append_only();
