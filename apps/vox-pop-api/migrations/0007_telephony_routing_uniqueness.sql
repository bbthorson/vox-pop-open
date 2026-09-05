-- 0007 — one phone number, one account.
--
-- Launch audit blocker 5. `connector_configs.settings` is an opaque jsonb blob
-- the control plane does not interpret, and telephony keeps its routing fields
-- in it: `phoneNumber` (what `GET /call-forwarding/by-phone` resolves an
-- inbound SIP call against) and `voxpopNumber` (the same for `by-dedicated`).
--
-- 0002 indexed both, for speed. Neither was unique, so nothing at the storage
-- layer objected to two accounts claiming the same number — and until this
-- change landed alongside it, the user-facing config write accepted both fields
-- straight from the request body. Writing another user's forwarded number into
-- your own config was a supported operation, and `LIMIT 1` on the lookup then
-- decided whose inbox their calls landed in.
--
-- The write path is closed in the same change (`SYSTEM_OWNED_SETTINGS` in
-- `packages/hosted/services/connector-config.ts`). This is the half that holds
-- when a future writer forgets: a duplicate becomes an error at the row rather
-- than an ambiguity resolved by whichever row the planner returns first.
--
-- ## Why the predicates differ between the two
--
-- `phoneNumber` is the user's own line. Two accounts forwarding from one number
-- is never legitimate, so the index covers every telephony row.
--
-- `voxpopNumber` is the number Vox Pop answers on, and on the FREE tier that is
-- the single shared `TWILIO_PHONE_NUMBER` every free user gets — so a unique
-- index across all rows would reject the second free setup. Only the paid tier
-- buys a dedicated DID, and only paid rows are what `by-dedicated` matches
-- (`settings ->> 'tier' = 'paid'`), so the uniqueness is scoped the same way
-- the query is.
--
-- ## Nulls
--
-- `settings ->> 'key'` yields NULL for a row without the key, and Postgres
-- treats NULLs as distinct in a unique index — so a config that has not been
-- through setup yet does not collide with another one. That is the behaviour we
-- want and it needs no special casing.
--
-- ## If this fails to apply
--
-- A duplicate already exists. Find it before doing anything else — under the
-- old write path a duplicate is evidence of the hijack, not of a bug:
--
--   SELECT settings ->> 'phoneNumber' AS phone, array_agg(owner_id)
--     FROM connector_configs
--    WHERE connector_type = 'telephony' AND settings ->> 'phoneNumber' IS NOT NULL
--    GROUP BY 1 HAVING count(*) > 1;
--
-- Resolve by hand (the account that verified it keeps it), then re-run.

-- The non-unique 0002 indexes are redundant once these exist: a unique index
-- serves the same lookups. Dropped rather than left, so the table does not
-- carry two indexes on one expression.
DROP INDEX IF EXISTS connector_configs_telephony_phone_idx;
DROP INDEX IF EXISTS connector_configs_telephony_voxpop_idx;

CREATE UNIQUE INDEX IF NOT EXISTS connector_configs_telephony_phone_key
    ON connector_configs ((settings ->> 'phoneNumber'))
    WHERE connector_type = 'telephony';

CREATE UNIQUE INDEX IF NOT EXISTS connector_configs_telephony_voxpop_key
    ON connector_configs ((settings ->> 'voxpopNumber'))
    WHERE connector_type = 'telephony' AND settings ->> 'tier' = 'paid';
