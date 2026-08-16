-- 0001 — Wave 1: the seven leaf adapters.
--
-- `specs/future/cloudflare-migration.md` § 6, Wave 1. The tables behind
-- `adapters/outbound/postgres/`: fcm-token-store, user-badge-counters,
-- user-sip-enrichment, prompt-app-state, voicemail-routing,
-- connector-config-dependencies, screening-dependencies.
--
-- Hand-authored, per § 5's closing note: the Zod schemas in `packages/shared`
-- stay the validation boundary and do NOT become the DDL. What is below is
-- structural; the semantics still live in `records.ts`.
--
-- ## Two conventions this file establishes for the later waves
--
-- 1. **`uid` is `text`, and it holds a Firebase uid.** § 7 item 2: this is
--    decided, not open. Every table here keys or references it as an opaque
--    string. Do not re-key mid-migration.
--
-- 2. **snake_case columns, camelCase records.** The adapters map at their own
--    boundary — one `rowTo…` function per table — rather than quoting
--    camelCase identifiers in SQL. Postgres folds unquoted identifiers to
--    lower case, so `"replyCount"` would have to be quoted at every single use
--    site, and the first place someone forgets is a runtime error.
--
-- ## What is deliberately NOT here
--
-- **No foreign keys to `users`.** Wave 1 owns the counters on `users` but not
-- the row's lifecycle — `user-identity-write.ts` creates users and does not
-- get ported until Wave 4. An FK from `fcm_tokens` or `user_sip` to a table
-- nothing yet populates would fail for every user who signs up during the
-- strangler window, which is a constraint that can only manufacture outages.
-- Wave 4 adds them, once one store owns the row. Marked `-- WAVE 4:` below.

-- ---------------------------------------------------------------------------
-- users — Wave 1 owns only the badge counters.
-- ---------------------------------------------------------------------------
--
-- Wave 4 (`user-profile-read.ts`, `user-identity-write.ts`) adds handle,
-- display_name, tier, and the rest via its own migration. The table is created
-- here because `user-badge-counters.ts` needs somewhere to count, and § 5 puts
-- the counters on `users` rather than in a table of their own.
--
-- The counters are `integer NOT NULL DEFAULT 0` rather than nullable: Firestore
-- left the fields absent until the first increment and the read path coalesced,
-- which is a defaulting rule Postgres can just enforce.
CREATE TABLE IF NOT EXISTS users (
    uid                 text PRIMARY KEY,
    new_replier_count   integer     NOT NULL DEFAULT 0,
    unread_reply_count  integer     NOT NULL DEFAULT 0,
    -- When the owner last acknowledged their badges. Null = never.
    last_seen_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- user_sip — 1:1 with a user. Firestore `users/{uid}/enrichment/sip`.
-- ---------------------------------------------------------------------------
--
-- Note the path: `enrichment/sip`, NOT `private_data/sip`. § 5's mapping table
-- says `private_data`, and it is wrong — `user-sip-enrichment.ts` has always
-- read `enrichment/sip`. The distinction matters to the backfill, which is why
-- it is recorded here and not silently corrected.
--
-- Kept as its own table rather than columns on `users`, mirroring the privacy
-- split the Firestore layout encoded: `sip_secret` is a credential, and a
-- separate table is something a later Wave can revoke access to on its own.
CREATE TABLE IF NOT EXISTS user_sip (
    uid           text PRIMARY KEY,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    sip_uri       text        NOT NULL,
    sip_username  text        NOT NULL,
    sip_secret    text        NOT NULL,
    -- Matches `SipEnrichmentSchema.provider`. Left unconstrained on purpose:
    -- the adapter answers a boolean ("is there a valid enrichment"), parses
    -- with Zod, and reads an unrecognised provider as *absent* rather than
    -- throwing. A CHECK here would turn that soft read into a write-time crash
    -- for whichever provider gets added next.
    provider      text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- fcm_tokens — 1:N. Firestore `users/{uid}/private_data/fcm.tokens[]`.
-- ---------------------------------------------------------------------------
--
-- The array field becomes a row per device, which is § 5's "fixes
-- arrayUnion/arrayRemove at the same time". Both of those were idempotent, and
-- the composite PK is what keeps them idempotent here: register is
-- `ON CONFLICT DO NOTHING`, disable is a `DELETE` that matches nothing.
--
-- The PK is `(uid, token)` and not `(token)`. A single FCM token really should
-- only ever belong to one device and therefore one user, but Firestore never
-- enforced that and there is no evidence for it in the existing data — a
-- global unique constraint would be a new invariant introduced by a port,
-- which is how a migration quietly starts rejecting writes that used to work.
CREATE TABLE IF NOT EXISTS fcm_tokens (
    uid         text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    token       text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, token)
);

-- ---------------------------------------------------------------------------
-- prompt_app_state — Vox Pop app state per Antiphony post.
-- ---------------------------------------------------------------------------
--
-- `post_id` is an Antiphony post id, not one of ours, so it is `text` with no
-- FK — the canonical record lives in another service entirely.
--
-- `status` has NO check constraint, and that is load-bearing. The Firestore
-- read maps any unrecognised status to 'live' precisely so a doc written by a
-- future build cannot make a prompt vanish from its owner's list; a CHECK would
-- move that failure from a tolerant read to a rejected write and lose the
-- property. The adapter keeps doing the mapping.
CREATE TABLE IF NOT EXISTS prompt_app_state (
    post_id        text PRIMARY KEY,
    reply_count    integer     NOT NULL DEFAULT 0,
    last_reply_at  timestamptz,
    status         text        NOT NULL DEFAULT 'live',
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- user_app_state + voicemail_extensions — voicemail routing.
-- ---------------------------------------------------------------------------
--
-- § 5 maps `user_app_state/{uid}` to one table. This is **two**, and the split
-- is the one deliberate structural change in Wave 1.
--
-- The Firestore document held `voicemail.extensions` as a `digits → postId`
-- map, and `voicemail-routing.ts` maintained two invariants over it by hand,
-- inside a transaction: an extension addresses exactly one prompt, and a prompt
-- answers to at most one extension. Both are unique constraints once the map is
-- rows, so the transaction stops being what *enforces* them and becomes only
-- what makes the move atomic. That is the same trade § 5 celebrates for
-- organization members ("the defense becomes structurally impossible").
--
-- The reason the map existed — that the IVR must read the whole menu in one
-- round trip — survives: one query with a join still does.
CREATE TABLE IF NOT EXISTS user_app_state (
    uid                text PRIMARY KEY,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- Antiphony post id a caller reaches by default. NULL = fall back to the
    -- user's newest live prompt, resolved in `system-voicemail.ts`. NULL is a
    -- real, reachable state, not "unset pending configuration".
    default_prompt_id  text,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS voicemail_extensions (
    uid        text NOT NULL,
    -- Keypad code, 1–6 digits (`EXTENSION_PATTERN` in
    -- `@vox-pop/shared/types/voicemail`). Text, not integer: '007' and '7' are
    -- different codes to a caller, and integer would collapse them.
    extension  text NOT NULL,
    post_id    text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Invariant 1: within one owner, an extension addresses one prompt.
    PRIMARY KEY (uid, extension),
    -- Invariant 2: within one owner, a prompt answers to at most one extension.
    -- This is what makes re-assignment a move rather than an accumulation —
    -- the old hand-written `Object.entries(...).filter(...)` drop.
    UNIQUE (uid, post_id)
);

-- Rows are always fetched for a whole owner at once (the IVR menu, the
-- settings screen). The PK already covers `uid`-prefixed lookups, so no
-- further index is needed.

-- ---------------------------------------------------------------------------
-- connector_configs — Plan B control plane.
-- ---------------------------------------------------------------------------
--
-- Firestore `connector_configs/{ownerId}/items/{connectorType}`. The two-level
-- path was only ever a composite key; here it is one.
--
-- `settings` and `status` stay JSON. `settings` is opaque by contract — the BFF
-- never interprets it, the connector app validates its own shape on read — so
-- giving it columns would be inventing a schema for data this service has
-- promised not to understand. `status` is a small closed shape
-- (`ConnectorStatusSchema`) but carries an open `data` blob for the same
-- reason.
--
-- `secret_ref` is a POINTER into a secret store. Raw secrets are never stored
-- here; that has not changed and must not.
CREATE TABLE IF NOT EXISTS connector_configs (
    owner_id        text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    connector_type  text NOT NULL,
    settings        jsonb       NOT NULL DEFAULT '{}'::jsonb,
    secret_ref      text,
    enabled         boolean     NOT NULL DEFAULT false,
    status          jsonb       NOT NULL DEFAULT '{"state":"unconfigured"}'::jsonb,
    created_at      timestamptz NOT NULL,
    updated_at      timestamptz NOT NULL,
    PRIMARY KEY (owner_id, connector_type)
);

-- ---------------------------------------------------------------------------
-- screening_rules — per-user allowlist.
-- ---------------------------------------------------------------------------
--
-- Firestore `users/{uid}/private_data/screening/rules/{ruleId}`. The
-- intermediate `private_data/screening` document was pure path plumbing and
-- disappears, exactly as § 5 predicted.
--
-- `id` is the PK, but every adapter method still filters on `owner_id` as
-- well. Firestore got that scoping for free from the path; here it has to be
-- written, and it is the difference between "read a rule" and "read anyone's
-- rule if you can guess an id".
CREATE TABLE IF NOT EXISTS screening_rules (
    id          text PRIMARY KEY,
    owner_id    text NOT NULL,  -- WAVE 4: REFERENCES users(uid) ON DELETE CASCADE
    -- E.164. The format is enforced by `ScreeningRuleRecordSchema` at the
    -- boundary; not duplicated as a CHECK, so there is one definition of what a
    -- valid number is rather than two that can drift.
    e164        text NOT NULL,
    label       text,
    action      text NOT NULL,
    source      text NOT NULL,
    -- NULL = permanent. A date = a self-expiring exception, enforced at read
    -- time by `ScreeningService.getActiveRules` — there is no sweeper, and this
    -- table is not one of the six TTL'd collections in § 5.
    expires_at  timestamptz,
    created_at  timestamptz NOT NULL
);

-- `listRules` is `WHERE owner_id = $1 ORDER BY created_at DESC` — the one query
-- shape this table has, and the index that serves it.
CREATE INDEX IF NOT EXISTS screening_rules_owner_created_idx
    ON screening_rules (owner_id, created_at DESC);
