-- 0002 — Wave 2: enrichment and CRM.
--
-- `specs/future/cloudflare-migration.md` § 6, Wave 2. The tables behind
-- `adapters/outbound/postgres/`: reply-app-enrichment, person-enrichments-
-- dependencies, people-projection.
--
-- Conventions are 0001's and unchanged: `uid` is `text` holding a Firebase uid,
-- columns are snake_case and records are camelCase with one `rowTo…` mapper per
-- table, and the Zod schemas in `packages/shared` stay the validation boundary
-- rather than becoming the DDL. `-- WAVE 4:` again marks the foreign keys that
-- cannot exist until one store owns the `users` row.
--
-- ## Wave 2 is four adapters and three tables
--
-- `call-forwarding-dependencies.ts` gets no table here. § 6 lists it as
-- "(shares `items`; confirm ownership during the port)" — confirmed, and the
-- answer is that it owns nothing at all. It is a pure *reader* of the connector
-- config store that 0001 already created: two collection-group queries over
-- `connector_configs/{uid}/items/telephony`, which in Postgres are two SELECTs
-- against `connector_configs`. See the note at the bottom of this file.
--
-- ## The composite keys are real keys now
--
-- Two of the three tables were keyed in Firestore by a string built out of two
-- ids — `{viewerUid}_{targetUid}` for person enrichments, and a
-- `{ownerUid}/items/{personUid}` path for people. Both become
-- `PRIMARY KEY (a, b)`. That is the same trade 0001 made for `connector_configs`
-- and `voicemail_extensions`, and it retires a latent correctness problem in the
-- person-enrichment case specifically — see below.

-- ---------------------------------------------------------------------------
-- reply_enrichments — Vox Pop app-enrichment per reply.
-- ---------------------------------------------------------------------------
--
-- Firestore `enrichments/replies/items/{postId}`, keyed by Antiphony **post
-- id**. Like `prompt_app_state`, `post_id` is an id from another service, so it
-- is `text` with no FK — the canonical reply lives in Antiphony.
--
-- One row per reply, not one per (reply, viewer): a reply has exactly one
-- recipient, the thread-root author, so notes / read-state / triage are
-- single-valued. That is the standing argument in the port and it has not
-- changed.
--
-- ## Columns, not a jsonb blob
--
-- `connector_configs.settings` is jsonb because the BFF has *promised not to
-- understand it*. The opposite is true here: `ReplyAppEnrichmentRecordSchema` is
-- a closed shape this service both writes and reads, `ai_status` and
-- `ai_attempted_at` have to be indexable for the sweep below, and giving the
-- rest columns costs nothing. Opaque-by-contract earns jsonb; merely having
-- several fields does not.
--
-- ## No CHECK constraints on the enums
--
-- Same reasoning as `prompt_app_state.status` in 0001, and it applies to
-- `ai_status`, `sentiment`, `energy_level` and `status` alike. The read path
-- validates with Zod and treats a drifted row as absent; a CHECK would move that
-- tolerant read to a rejected write, so a build that added one `aiStatus` value
-- would start failing writes against an older schema instead of degrading.
CREATE TABLE IF NOT EXISTS reply_enrichments (
    post_id           text PRIMARY KEY,
    -- Private notes by the prompt author about this reply.
    notes             text,
    -- 'pending' | 'complete' | 'error' | 'skipped_too_short' | 'gated'.
    ai_status         text,
    ai_error          text,
    -- When the enrichment consumer last *tried* — written on every attempt,
    -- success or not. Distinct from `ai_status`, which records the outcome.
    -- NULL = never attempted, which is a state the sweep must be able to see;
    -- see the index below, where that turns out to matter a great deal.
    ai_attempted_at   timestamptz,
    ai_summary        text,
    ai_labels         text[],
    -- Fallback transcript, written only when Antiphony's transcription service
    -- is off. The composed read prefers `AudioEmbedView.transcript`. Antiphony
    -- owns transcription (see CLAUDE.md); this column is the fallback, not a
    -- second implementation of it.
    transcription     text,
    -- 'Positive' | 'Negative' | 'Neutral'.
    sentiment         text,
    -- 'High' | 'Low' | 'Neutral'. Must match `ReplyRecordSchema.energyLevel`.
    energy_level      text,
    -- `double precision`, not `integer`, because the schema says
    -- `z.number().min(1).max(10)` and not `z.number().int()`. Storing it as an
    -- integer would round at the storage layer — a behaviour change smuggled in
    -- by a port, and invisible until someone compared two scores.
    engagement_score  double precision,
    -- Inbox triage, owned by the prompt author. 'archived' hides the reply from
    -- the default inbox; it does NOT delete the Antiphony post. NULL ⇒ live.
    status            text,
    -- When the author marked this reply read. NULL ⇒ unread.
    --
    -- Note what NULL does for free here. The Firestore binding had to map the
    -- port's `null`-means-clear convention onto `FieldValue.delete()`, because a
    -- document distinguishes a stored null from an absent key, and storing null
    -- left `readAt` present-but-null where any future `orderBy('readAt')` would
    -- match it. A NULL column *is* absence, so the sentinel disappears and
    -- "never read" and "marked unread again" are the same state by construction
    -- rather than by an adapter remembering to make them so.
    read_at           timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

-- The sweep's work queue: `WHERE ai_status = $1 ORDER BY ai_attempted_at ASC`,
-- least-recently-attempted first. The ordering is the port's contract, not an
-- implementation detail — an id-ordered version hands the sweep the same first
-- N rows every pass, so one permanently-`pending` reply starves everything
-- behind it.
--
-- `NULLS FIRST` is the whole point of this index, and it *fixes a defect*.
-- Firestore's `orderBy` excludes documents that lack the field, so a reply
-- written before `aiAttemptedAt` existed was invisible to the sweep forever —
-- the Firebase binding's header records this, and `enqueueReplyEnrichment`
-- seeds the field at creation purely to work around it. Postgres has no such
-- rule: NULL sorts, and `NULLS FIRST` puts never-attempted rows at the front of
-- the queue, which is what the port's contract says should happen and what the
-- Firestore implementation could not do. The seeding write is now belt-and-
-- braces rather than load-bearing.
CREATE INDEX IF NOT EXISTS reply_enrichments_ai_queue_idx
    ON reply_enrichments (ai_status, ai_attempted_at ASC NULLS FIRST);

-- ---------------------------------------------------------------------------
-- person_enrichments — per-viewer CRM about a target person.
-- ---------------------------------------------------------------------------
--
-- Firestore `enrichments/people/items/{viewerUid}_{targetUid}`. The id was a
-- composite key spelled as string concatenation; here it is a composite key.
--
-- ## This retires a real prefix-collision bug, not just some string handling
--
-- `listViewerEnrichments` was a documentId() range scan from `viewerUid + '_'`
-- up to that same prefix plus a high-code-point sentinel — the standard
-- Firestore prefix match. Prefix matching cannot tell a separator from a uid
-- character.
-- A viewer `alice` and a viewer `alice_bob` produce prefixes `alice_` and
-- `alice_bob_`, and every document belonging to `alice_bob` also matches
-- `alice`'s prefix — so `alice` would read `alice_bob`'s private CRM notes.
-- Firebase uids are alphanumeric today, which is the only reason this has never
-- fired; `targetUidFromId` in `@vox-pop/hosted/services/person-enrichments`
-- already hedges against underscored uids, so the concern was live enough to
-- have been written down.
--
-- `WHERE viewer_uid = $1` cannot have that bug. The isolation stops depending on
-- what characters a uid happens to contain.
--
-- The record's `id` field stays the concatenated string — the adapter rebuilds
-- it in its row mapper — so `PersonEnrichmentRecordSchema` and every caller of
-- `targetUidFromId` are untouched. The composite key is a storage fact.
CREATE TABLE IF NOT EXISTS person_enrichments (
    viewer_uid    text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- Deliberately NO foreign key, in Wave 4 either. A target may be a person
    -- the viewer imported or named who has no `users` row at all
    -- (`specs/future/contact-creation.md`), and the viewer's notes about them
    -- must outlive the target's account regardless.
    target_uid    text NOT NULL,
    -- The viewer's own label for the target. '' means "no label" — that is how
    -- a cleared field arrives from the merge-write — and read paths treat '' and
    -- NULL the same, so this is not NOT NULL.
    display_name  text,
    notes         text,
    tags          text[],
    -- Scheme-prefixed identifiers the viewer has declared to be the same person:
    -- 'uid:…', 'did:plc:…', 'handle:…', 'tel:…', 'mailto:…'. Kept as a set-like
    -- array to match `arrayUnion` semantics; the adapter dedups on append.
    aliases       text[],
    last_updated  timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (viewer_uid, target_uid)
);

-- `listViewerEnrichments` is `WHERE viewer_uid = $1`, which the primary key's
-- leading column already serves. No further index.

-- ---------------------------------------------------------------------------
-- people — the audience projection, one row per (owner, replier).
-- ---------------------------------------------------------------------------
--
-- Firestore `people/{ownerUid}/items/{personUid}`. Maintained at write time by
-- `recordPersonReply`, because the read it replaces recomputed the whole
-- audience per page load and the reply documents it scanned no longer exist
-- locally — they are Antiphony posts now. The projection's justification is in
-- the Firebase binding's header and is unaffected by where it is stored.
--
-- ## The upsert is why this port is worth doing
--
-- Firestore has no "set only if absent" primitive, so `first_reply_at` was
-- protected by attempting `create()`, catching gRPC ALREADY_EXISTS, and falling
-- through to a merge-write with `FieldValue.increment` — two round trips on
-- every repeat replier, and a `catch` block that has to re-throw anything that
-- is not code 6 or it silently swallows real failures.
--
-- `ON CONFLICT (owner_uid, person_uid) DO UPDATE` is one statement, one round
-- trip, and `first_reply_at` is preserved by simply not appearing in the SET
-- list. Atomicity is the same as `FieldValue.increment`'s and for the same
-- reason: the read and the write are one statement.
CREATE TABLE IF NOT EXISTS people (
    owner_uid      text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- The replier. No FK for the same reason as `person_enrichments.target_uid`,
    -- plus one specific to this table: a caller who withholds caller ID is
    -- attributed to the shared `ANONYMOUS_CALLER_UID` literal, which by design
    -- has no `users` row at all.
    person_uid     text NOT NULL,
    total_replies  integer     NOT NULL DEFAULT 0,
    first_reply_at timestamptz NOT NULL,
    last_reply_at  timestamptz NOT NULL,
    PRIMARY KEY (owner_uid, person_uid)
);

-- `listPeople` is `WHERE owner_uid = $1 ORDER BY last_reply_at DESC LIMIT n`.
-- The primary key's leading column gets the scoping but not the ordering, so
-- unlike the two tables above this one does need its own index.
CREATE INDEX IF NOT EXISTS people_owner_last_reply_idx
    ON people (owner_uid, last_reply_at DESC);

-- ---------------------------------------------------------------------------
-- call_forwarding — deliberately not a table.
-- ---------------------------------------------------------------------------
--
-- Recorded here because "there is no table" is a migration decision, and the
-- next person to read § 6's Wave 2 list will count four adapters and three
-- CREATE TABLEs and want to know which one is missing and why.
--
-- `call-forwarding-dependencies.ts` answers two questions — "which uid owns
-- this phone number" and "which uid owns this dedicated number" — and both are
-- reverse lookups into the connector-config store that 0001 created. Plan B B3'
-- retired the per-user call-forwarding config; the data has lived at
-- `connector_configs/{uid}/items/telephony` ever since. The adapter reads; it
-- has never written.
--
-- Two consequences worth stating:
--
--  1. **It has no backfill.** Its data was backfilled by Wave 1.
--  2. **It could not have shipped before Wave 1 did.** An adapter with no
--     storage of its own is not independent of the wave that owns its storage —
--     which is the one place § 6's dependency ordering is understated, since it
--     grouped this adapter by size rather than by what it reads.
--
-- The reverse lookups need an index. Firestore needed a composite index in
-- `firestore.indexes.json` for each; here the predicates are on jsonb keys
-- inside `settings` and `status`, so these are expression indexes.
--
-- Partial, on `connector_type = 'telephony'`, because that predicate is in both
-- queries and is the only connector type these lookups will ever match — so the
-- index covers the rows it can serve rather than every connector ever added.
CREATE INDEX IF NOT EXISTS connector_configs_telephony_phone_idx
    ON connector_configs ((settings ->> 'phoneNumber'))
    WHERE connector_type = 'telephony';

CREATE INDEX IF NOT EXISTS connector_configs_telephony_voxpop_idx
    ON connector_configs ((settings ->> 'voxpopNumber'))
    WHERE connector_type = 'telephony';
