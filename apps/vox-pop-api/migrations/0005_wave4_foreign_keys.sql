-- 0005 — Wave 4: the foreign keys 0001–0003 deferred.
--
-- Nine columns across the three earlier migrations carry a `-- WAVE 4:` marker.
-- This settles all nine, plus `voicemail_extensions.uid` and
-- `organization_members.uid`, which want the same constraint and were simply
-- never marked.
--
-- ## Why this is a separate file from 0004
--
-- Because it can only be applied to a database whose `users` table is already
-- complete, and 0004 is what makes completeness *possible* rather than what
-- achieves it. The operator sequence is:
--
--     npm run migrate:prod           # 0004 — shape
--     npm run backfill:wave4:prod    # rows
--     npm run migrate:prod           # 0005 — constraints
--
-- Folding these into 0004 would make it fail against any database already
-- holding Wave 1–3 data, which is every database this migration will ever run
-- against. The two-step is not caution; it is the only order that works.
--
-- **Run `verify:wave4:prod --preflight` before this.** It reports, per column,
-- how many distinct uids are present and how many have no `users` row. A single
-- orphan turns this migration into a rollback, and the failure message names one
-- constraint rather than the row that violated it.
--
-- ## What an FK buys, now that it is affordable
--
-- 0001 declined these because "an FK to a table nothing yet populates would fail
-- for every user who signs up during the strangler window". That window closes
-- here. What replaces it is a database-enforced version of a fact the code has
-- always assumed: **an authenticated uid has a profile row.** Every one of these
-- tables is written on behalf of somebody who signed in, and the identity writer
-- creates the row before any of them can be reached.
--
-- The concrete payoff is the badge counters. `resetBadgeCounter` and
-- `incrementUnreadReplyCount` upserted into `users`, on the explicit grounds
-- that between Wave 1 and Wave 4 a real user might have no row and a strict
-- UPDATE would silently drop every badge. Both headers say Wave 4 should
-- revisit it. With these constraints in place the premise that made the strict
-- version honest — "a missing row means a nonexistent user" — is true again and
-- checkable, so both go strict in this same change. An upsert now would not be
-- a safety net; it would be a way to create a row for a user the identity
-- writer never saw and never notice.
--
-- ## ON DELETE CASCADE, and the one place it is wrong
--
-- Every FK below cascades, because each of these rows is *about* a user and has
-- no meaning without them. That is safe specifically because nothing deletes a
-- user: `deactivateUser` is a soft delete by design (a hard delete of an author
-- would leave dangling references in Antiphony, which has no idea Vox Pop users
-- exist), and `purgeOrphanedUser` only runs against a uid created seconds ago
-- that never reached a client. The cascade is a correctness statement about
-- ownership, not a routine code path.
--
-- Three uid-shaped columns deliberately get **no** FK, and 0002 already argues
-- two of them:
--
--   - `person_enrichments.target_uid` — a viewer's notes may be about someone
--     who has no account at all, and must outlive one who deletes theirs.
--   - `people.person_uid` — a caller withholding caller ID is attributed to the
--     shared `ANONYMOUS_CALLER_UID` literal, which by design has no row.
--   - `handles.uid` and `organizations.owner_id` — both can hold the literal
--     `'system'`, which is an org reservation rather than a person. See 0004.
--
-- ## Why this is a loop and not eleven `ALTER TABLE` statements
--
-- Two reasons, and the second is the binding one.
--
-- Every migration in this directory has to be safe to **re-run** — that is what
-- `CREATE TABLE IF NOT EXISTS` buys everywhere else, it is the recovery path for
-- a file that failed partway, and `testing/migrations.test.ts` asserts it by
-- applying the whole set twice. Postgres has no `ADD CONSTRAINT IF NOT EXISTS`,
-- so idempotence has to be written by hand. Eleven copies of a `pg_constraint`
-- guard is eleven chances to paste the wrong constraint name into the guard and
-- silently skip a constraint that was never added.
--
-- The list below is then the actual inventory — one line per column, which is
-- the thing a reader wants to check against the `-- WAVE 4:` markers.

DO $$
DECLARE
    fk    record;
    fname text;
BEGIN
    FOR fk IN
        SELECT * FROM (VALUES
            -- Wave 1 — the five marked in 0001, plus one it never marked.
            ('user_sip',              'uid'),
            ('fcm_tokens',            'uid'),
            ('user_app_state',        'uid'),
            ('connector_configs',     'owner_id'),
            ('screening_rules',       'owner_id'),
            -- Unmarked in 0001, but the same relationship: an extension is a
            -- keypad code on one owner's voicemail menu. It was missed by the
            -- marker sweep because the table reads as sitting *under*
            -- `user_app_state` — but the two are siblings keyed on `uid`, not
            -- parent and child, so the constraint belongs here too.
            ('voicemail_extensions',  'uid'),

            -- Wave 2 — the two marked in 0002. Only the viewer / owner side;
            -- `target_uid` and `person_uid` are argued against above.
            ('person_enrichments',    'viewer_uid'),
            ('people',                'owner_uid'),

            -- Wave 3 — the two marked in 0003, and the two where CASCADE stops
            -- being bookkeeping: a deleted user must not leave a redeemable
            -- refresh family or a live handoff code behind. That is also why
            -- `revokeRefreshTokens` — § 7's fourth Firebase Auth call — is
            -- already ours: it is `DELETE FROM refresh_tokens WHERE uid = $1`,
            -- and this constraint makes the user-deletion case automatic.
            ('refresh_tokens',        'uid'),
            ('atproto_handoff_codes', 'uid'),

            -- Wave 4's own. Declared without the constraint in 0004 for the
            -- same reason as everything above: 0004 runs before the backfill.
            -- The org-side FK *is* inline there, because both tables are
            -- created empty in that file and the backfill inserts organizations
            -- before their members.
            ('organization_members',  'uid')
        ) AS t (table_name, column_name)
    LOOP
        fname := format('%s_%s_fkey', fk.table_name, fk.column_name);
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = fname) THEN
            EXECUTE format(
                'ALTER TABLE %I ADD CONSTRAINT %I '
                'FOREIGN KEY (%I) REFERENCES users (uid) ON DELETE CASCADE',
                fk.table_name, fname, fk.column_name
            );
        END IF;
    END LOOP;
END $$;
