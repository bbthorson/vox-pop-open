-- ---------------------------------------------------------------------------
-- push_receipts — Expo push tickets waiting for their delivery receipt.
-- ---------------------------------------------------------------------------
--
-- Expo answers a send with a *ticket*. A device Expo already knows is dead is
-- reported there (`DeviceNotRegistered`), but a rejection that only APNs or FCM
-- discovers arrives later, in a *receipt* fetched by ticket id. Receipts are
-- ready about 15 minutes after the send and Expo keeps them for 24 hours.
--
-- One row per accepted ticket, holding what pruning needs: whose device and
-- which token. The hourly cron (`lib/push-receipt-sweep.ts`) reads the rows old
-- enough to have a receipt, prunes the devices whose receipt says
-- `DeviceNotRegistered`, and deletes every row it got an answer for. A row
-- older than 24 hours has no receipt left to fetch and is dropped unread.
--
-- The device is not a foreign key: `push_tokens` rows come and go (a device
-- re-registers, a user signs out), and a receipt for a token that is already
-- gone is simply a no-op prune.
CREATE TABLE IF NOT EXISTS push_receipts (
    ticket_id   text        PRIMARY KEY,
    uid         text        NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    token       text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_receipts_created_at_idx ON push_receipts (created_at);
