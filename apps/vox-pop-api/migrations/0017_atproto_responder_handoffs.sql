-- ---------------------------------------------------------------------------
-- atproto_responder_handoffs — 120-second, single-use AT Protocol sign-in
-- handoff for repliers on the capture surface (apps/public).
-- ---------------------------------------------------------------------------
--
-- The sibling of `atproto_handoff_codes` (0003), for a different door. A replier
-- on voxpop.audio signs in through apps/web's AT Protocol client, because that
-- origin is the one PDSes know; the callback parks the replier's uid here
-- against a one-time code and sends the browser back to the prompt page, which
-- redeems the code at `POST /api/v1/auth/atproto/responder`.
--
-- Why a table of its own rather than a row in `atproto_handoff_codes`:
--
--  - It parks **no credential**. That table holds a minted session pair because
--    the mobile app redeems through apps/web, which cannot mint. The BFF
--    redeems this one itself, so it mints the responder session at redemption,
--    in-process, exactly as `/auth/otp/verify` does — and a row that leaks
--    from here is a uid, not a live session.
--  - A responder session has no refresh token, and those columns are NOT NULL.
--  - Keeping the two apart means a mobile code can never be redeemed as a
--    responder session or the reverse: each door reads only its own table.
--
-- The verifier is the same PKCE-style secret as in 0003: generated in the
-- browser, kept in its sessionStorage, sent to apps/web in a form POST body,
-- never in a URL. It also stops login CSRF: a code an attacker obtained for
-- their own account is bound to their verifier, not the victim's.

CREATE TABLE IF NOT EXISTS atproto_responder_handoffs (
    code       text PRIMARY KEY,
    uid        text NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
    verifier   text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS atproto_responder_handoffs_created_idx
    ON atproto_responder_handoffs (created_at);
