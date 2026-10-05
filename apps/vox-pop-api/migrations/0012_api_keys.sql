-- ---------------------------------------------------------------------------
-- api_keys — personal API keys for a creator's own scripts
-- ---------------------------------------------------------------------------
--
-- A key is exchanged at `POST /api/v1/auth/token` for a 15-minute session JWT
-- with the `api` audience, which only opt-in routes accept (today: the bulk
-- export). The key itself never authenticates a request, so the verifier on
-- every request stays JWT-only and pays no database read.
--
-- Same storage rules as `refresh_tokens`: the stored value is the sha256 of
-- the key, never the key, so a dump or a console screenshot leaks nothing
-- usable. The plaintext is shown to the creator once, at creation.
--
-- Revoked rows are kept (with `revoked_at` set) rather than deleted, so the
-- settings list can say "revoked" instead of a key silently vanishing. They
-- leave with the user, via the foreign key.
CREATE TABLE IF NOT EXISTS api_keys (
    id            text        PRIMARY KEY,
    uid           text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    -- What the creator called it ("Export script on my laptop").
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    key_hash      text        NOT NULL UNIQUE,
    -- The key's last four characters, so the list can tell two keys apart
    -- without storing anything that helps reconstruct one.
    key_hint      text        NOT NULL CHECK (length(key_hint) = 4),
    created_at    timestamptz NOT NULL DEFAULT now(),
    -- Updated on each exchange; at most once per access-token lifetime per key.
    last_used_at  timestamptz,
    revoked_at    timestamptz
);

-- The settings list, and the per-user cap on live keys.
CREATE INDEX IF NOT EXISTS api_keys_uid_idx ON api_keys (uid, created_at DESC);
