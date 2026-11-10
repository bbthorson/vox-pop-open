-- 0018 — the dedicated-number unique index follows the rename to `numberKind`.
--
-- 0007 made a dedicated `voxpopNumber` unique, scoped to the rows the
-- `by-dedicated` lookup matches. At the time that was `settings ->> 'tier' =
-- 'paid'`. The field has since been renamed to `numberKind` (`dedicated` /
-- `shared`), and `findUidByDedicatedNumber` matches EITHER name — but the index
-- kept the old predicate, so a row that is dedicated by `numberKind` alone was
-- matched by the lookup and not covered by the uniqueness.
--
-- That gap was reachable: `numberKind` was also missing from
-- `SYSTEM_OWNED_SETTINGS` (`packages/hosted/services/connector-config.ts`), so
-- a user could PATCH `numberKind: 'dedicated'` onto a shared-number config and
-- have the lookup resolve the SHARED number to them. The write path is closed
-- in the same change; this is the half that holds if a future writer forgets.
--
-- The predicate is now exactly the lookup's. Keep the two in step: a row the
-- lookup can return must be a row this index constrains.
--
-- ## If this fails to apply
--
-- Two rows claim one number as dedicated. Under the old write path that is
-- evidence of the hijack above, not of a bug. Find them first:
--
--   SELECT settings ->> 'voxpopNumber' AS number, array_agg(owner_id)
--     FROM connector_configs
--    WHERE connector_type = 'telephony'
--      AND (settings ->> 'numberKind' = 'dedicated' OR settings ->> 'tier' = 'paid')
--    GROUP BY 1 HAVING count(*) > 1;
--
-- The account holding the matching `twilioNumberSid` keeps the number; reset
-- the other row's `numberKind` to `shared`, then re-run.

DROP INDEX IF EXISTS connector_configs_telephony_voxpop_key;

CREATE UNIQUE INDEX IF NOT EXISTS connector_configs_telephony_voxpop_key
    ON connector_configs ((settings ->> 'voxpopNumber'))
    WHERE connector_type = 'telephony'
      AND (settings ->> 'numberKind' = 'dedicated' OR settings ->> 'tier' = 'paid');
