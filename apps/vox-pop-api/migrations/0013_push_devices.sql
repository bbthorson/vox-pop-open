-- ---------------------------------------------------------------------------
-- push_tokens — one row per device a user can be pushed to. Replaces fcm_tokens.
-- ---------------------------------------------------------------------------
--
-- Push no longer goes through FCM from this service. Two transports remain:
--
--   kind = 'expo'  an Expo push token (`ExponentPushToken[...]`) from the mobile
--                  app; sent through Expo's push service.
--   kind = 'web'   a browser Web Push subscription (VAPID); `token` is the push
--                  service endpoint URL and `keys` holds its `p256dh` / `auth`.
--
-- `fcm_tokens` held native FCM registration tokens, which neither transport can
-- send to, so its rows are dropped rather than migrated: a device registers
-- again on its next app start / settings visit.
--
-- The primary key keeps `fcm_tokens`' shape (uid first, never the token alone),
-- for the same reason: a token is not proven to belong to one user.
DROP TABLE IF EXISTS fcm_tokens;

CREATE TABLE IF NOT EXISTS push_tokens (
    uid         text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    kind        text        NOT NULL CHECK (kind IN ('expo', 'web')),
    token       text        NOT NULL,
    -- Web Push only: { "p256dh": "...", "auth": "..." }. Null for expo.
    keys        jsonb,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, kind, token),
    CONSTRAINT push_tokens_keys_iff_web CHECK ((kind = 'web') = (keys IS NOT NULL))
);
