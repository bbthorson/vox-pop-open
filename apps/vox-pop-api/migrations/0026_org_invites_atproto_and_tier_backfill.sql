-- 0026 — AT Protocol org invites (drop email) + org tier billing reconciliation.
--
-- 1. Vox Pop has no user emails (sign-in is AT Protocol only since 2026-10-28),
--    so email-addressed org invites had nothing to match against at accept
--    (`specs/organizations.md` § 11). `organization_invites` has zero rows in
--    production; replace `email` with `target_did` + optional `target_handle`
--    so invites address a real AT Protocol identity and can be verified on
--    accept and listed in-app by the invitee.
--
-- 2. Backfill pre-2026-08-13 organizations that landed at `tier = 'business'`
--    with no subscription (`docs/tech-debt.md` § Org tier billing reconciliation)
--    so no org looks paid without a Stripe subscription.

ALTER TABLE organization_invites
    DROP COLUMN IF EXISTS email,
    ADD COLUMN IF NOT EXISTS target_did    text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS target_handle text;

ALTER TABLE organization_invites
    ALTER COLUMN target_did DROP DEFAULT;

CREATE INDEX IF NOT EXISTS organization_invites_target_did_idx
    ON organization_invites (target_did)
    WHERE status = 'pending';

UPDATE organizations
   SET tier = 'free'
 WHERE tier = 'business'
   AND subscription_status IS NULL;
