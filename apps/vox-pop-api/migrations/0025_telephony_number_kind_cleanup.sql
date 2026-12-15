-- 0025 — finish the CallForwardingConfig.tier → numberKind rename.
--
-- Part 1 (2026-10-04) added `numberKind` (`shared` | `dedicated`) alongside
-- legacy `tier` (`free` | `paid`), and 0018 widened the unique index on
-- dedicated numbers to match either name. Now that Part 1 is live on both
-- Workers, this migration:
--
--   1. Backfills `numberKind` on every telephony row (`paid` → `dedicated`,
--      anything else → `shared`) and removes the legacy `tier` key from
--      `settings`.
--   2. Narrows `connector_configs_telephony_voxpop_key` to predicate on
--      `numberKind = 'dedicated'` only, matching `findUidByDedicatedNumber`.

UPDATE connector_configs
   SET settings = jsonb_set(
           settings - 'tier',
           '{numberKind}',
           to_jsonb(
               CASE
                   WHEN settings ->> 'numberKind' = 'dedicated'
                     OR settings ->> 'tier' = 'paid'
                   THEN 'dedicated'::text
                   ELSE 'shared'::text
               END
           ),
           true
       )
 WHERE connector_type = 'telephony'
   AND settings IS NOT NULL
   AND (settings ? 'tier' OR NOT (settings ? 'numberKind'));

DROP INDEX IF EXISTS connector_configs_telephony_voxpop_key;

CREATE UNIQUE INDEX IF NOT EXISTS connector_configs_telephony_voxpop_key
    ON connector_configs ((settings ->> 'voxpopNumber'))
    WHERE connector_type = 'telephony'
      AND settings ->> 'numberKind' = 'dedicated';
