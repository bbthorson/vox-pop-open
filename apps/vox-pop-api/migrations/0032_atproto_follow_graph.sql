-- Cached public AT Protocol follow graph & profile snippets for People
-- (`specs/future/replier-atproto-identity.md` § 3.4). Deliberately omits
-- follower/following counts per product decision.

CREATE TABLE IF NOT EXISTS atproto_relationships (
    actor_did     TEXT        NOT NULL,
    target_did    TEXT        NOT NULL,
    follows_actor BOOLEAN     NOT NULL DEFAULT FALSE,
    actor_follows BOOLEAN     NOT NULL DEFAULT FALSE,
    fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_read_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (actor_did, target_did)
);

CREATE INDEX IF NOT EXISTS idx_atproto_relationships_stale
    ON atproto_relationships (last_read_at, fetched_at);

CREATE TABLE IF NOT EXISTS atproto_profiles_cache (
    did          TEXT        PRIMARY KEY,
    display_name TEXT,
    avatar_url   TEXT,
    bio          TEXT,
    fetched_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_read_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atproto_profiles_cache_stale
    ON atproto_profiles_cache (last_read_at, fetched_at);
