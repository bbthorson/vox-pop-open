-- Migration 0027: Atmosphere Groups OAuth session store and org <-> group link.
--
-- Phase 6 Milestone 1 (`specs/organizations.md` § 5 & § 9):
--   1. `atproto_group_oauth`: Postgres store for `@bbthorson/atproto-cf-auth`'s
--      `postgresStore` in `mode: 'session'`, holding sealed in-flight OAuth
--      states, short-lived start tokens, and long-lived confidential group
--      OAuth sessions (90-day grants) separately from the 10-minute
--      `atproto_oauth_states` table.
--   2. `organization_groups`: 1:1 link between a Vox Pop organization and its
--      Atmosphere Group DID, host origin, dialect (`org.atgrp` or
--      `fyi.opensocial`), authorizing admin, and session health state.

CREATE TABLE IF NOT EXISTS atproto_group_oauth (
    key        text PRIMARY KEY,
    value      text NOT NULL,
    expires_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_atproto_group_oauth_expires_at
    ON atproto_group_oauth (expires_at);

CREATE TABLE IF NOT EXISTS organization_groups (
    org_id                text PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    group_did             text NOT NULL UNIQUE,
    group_handle          text,
    group_host_url        text NOT NULL,
    dialect               text NOT NULL DEFAULT 'org.atgrp',
    authorized_by_user_id text NOT NULL,
    authorized_by_did     text,
    granted_scope         text,
    session_status        text NOT NULL DEFAULT 'active',
    session_error         text,
    last_verified_at      timestamptz,
    connected_at          timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
