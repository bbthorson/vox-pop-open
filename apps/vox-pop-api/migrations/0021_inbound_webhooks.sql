-- ---------------------------------------------------------------------------
-- inbound_webhooks — per-user provider-agnostic audio ingestion endpoints
-- ---------------------------------------------------------------------------
--
-- Lets a creator bring their own phone number, PBX (Telnyx, Asterisk, Vonage,
-- Twilio), or script without being locked into Vox Pop's Twilio infrastructure.
-- Each row gives the creator a dedicated `POST /api/v1/ingest/{id}` URL and a
-- 256-bit bearer token (`vpwh_…`) stored only as a sha256 digest (same model
-- as `api_keys` in `0012_api_keys.sql`).
--
-- When `prompt_id` is NULL, inbound audio lands on the owner's configured
-- default voicemail prompt, falling back to their newest live prompt.
CREATE TABLE IF NOT EXISTS inbound_webhooks (
    id            text        PRIMARY KEY,
    uid           text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    prompt_id     text,
    token_hash    text        NOT NULL UNIQUE,
    token_hint    text        NOT NULL CHECK (length(token_hint) = 4),
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at  timestamptz,
    revoked_at    timestamptz
);

CREATE INDEX IF NOT EXISTS inbound_webhooks_uid_idx ON inbound_webhooks (uid, created_at DESC);
