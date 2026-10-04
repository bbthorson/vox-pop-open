-- ---------------------------------------------------------------------------
-- reply_enrichments.root_post_id — which prompt a reply belongs to
-- ---------------------------------------------------------------------------
--
-- The prompt `analytics` rollup (F4): `avgEngagementScore` and
-- `sentimentBreakdown` on `PromptView` are aggregates of the per-reply scores in
-- this table, grouped by the thread-root prompt. Until now a row carried only
-- the reply's own post id, so there was nothing to group by and nothing wrote
-- the rollup at all.
--
-- ## Aggregated on read, not counted on write
--
-- `prompt_app_state.reply_count` is a counter bumped on write. The rollup is
-- deliberately not: a reply can be re-scored (`runReplyEnrichment(…, { force:
-- true })` is the documented upgrade path), so a running sum would double-count,
-- and a counter cannot be repaired without a script (see
-- `scripts/fix-reply-count.ts`). A grouped query over an indexed column cannot
-- drift.
--
-- ## Nullable, and filled two ways
--
-- New replies get it from `reply-creation.ts`, which already resolves the
-- thread root to bump `reply_count`. Rows written before this migration are
-- NULL until `scripts/backfill-reply-roots.ts` reads each reply's root from
-- Antiphony. A NULL row simply does not appear in any prompt's rollup, which
-- is the same "counts forward" posture `reply_count` has.
--
-- `text` with no FK, like `post_id`: the prompt lives in Antiphony.
ALTER TABLE reply_enrichments
    ADD COLUMN IF NOT EXISTS root_post_id text;

-- The rollup reads `WHERE root_post_id = ANY($1)` for a page of prompts.
-- Partial, because legacy rows without a root can never match.
CREATE INDEX IF NOT EXISTS reply_enrichments_root_post_idx
    ON reply_enrichments (root_post_id)
    WHERE root_post_id IS NOT NULL;
