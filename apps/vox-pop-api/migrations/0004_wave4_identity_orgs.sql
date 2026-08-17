-- 0004 — Wave 4: identity and organizations.
--
-- `specs/future/cloudflare-migration.md` § 6, Wave 4. The tables behind
-- `adapters/outbound/postgres/`: user-profile-read, user-identity-write,
-- organizations-dependencies, and the directory half of user-auth.
--
-- Conventions are 0001's: `uid` is `text` holding a Firebase uid, snake_case
-- columns mapped at each adapter's own boundary, Zod stays the validation
-- boundary rather than becoming the DDL.
--
-- ## This wave owns the row that every earlier wave deferred to
--
-- 0001 declined to write foreign keys to `users` because Wave 1 owned the
-- counters on that table but not the lifecycle of the row underneath them. That
-- changes here. The nine `-- WAVE 4:` markers across 0001–0003 are settled in
-- **`0005_wave4_foreign_keys.sql`**, not this file, and the split is
-- operational rather than cosmetic: those constraints can only be added once
-- every referenced uid has a row, so 0004 creates the shape, the Wave 4
-- backfill fills it, and 0005 locks it. Putting them here would make the
-- migration fail against any database that already carries Wave 1–3 data —
-- which is every database that matters.
--
-- ## The uid is not re-keyed, and this is the wave that had to resist it
--
-- § 7 item 2 predicted the temptation lands exactly here, and it does: this is
-- the file where a Firebase-shaped id in a table we own looks like leftover
-- debt. It is not debt. `uid` stays the Firebase uid because it is the `sub` of
-- every issued session JWT, half of every `enrichments/people` composite id,
-- and the join key `X-Antiphony-Acting-Actor` carries to the platform. Changing
-- it is a separate project with a written session-invalidation plan, not a
-- side effect of porting a schema.
--
-- ## `handles` stays its own table
--
-- § 5 notes it could collapse into a `UNIQUE` index on `users.handle`, and
-- explicitly defers that: the reservation dance in `user-identity-write.ts` is
-- subtle, and the collapse is a behaviour change dressed as a simplification.
-- Two concrete reasons visible from the data, both of which would have to be
-- solved first:
--
--   1. Eight of the thirteen live users store `handle = ''` — the unonboarded
--      marker `ensureUserStub` writes deliberately. A `UNIQUE` on
--      `users.handle` rejects the second one.
--   2. A handle row can be held by an **organization**, which has no `users`
--      row at all. See the `handles.uid` note below.

-- ---------------------------------------------------------------------------
-- users — the profile columns. The table itself is 0001's.
-- ---------------------------------------------------------------------------
--
-- 0001 created `users` for the badge counters and said Wave 4 would add "handle,
-- display_name, tier, and the rest via its own migration". This is that.
--
-- ## What is here is what is *stored*, not what the schema declares
--
-- `ProfileViewSchema` is a deprecated four-layer stack whose widest tier carries
-- `blockedUsers`, `followers`, `following`, `reportCount`, `isBanned`, `badges`,
-- `settings`, `lastActiveAt`, `promptAudioUrl`, `totalPrompts`, `totalReplies`
-- and `favoritePromptId`. A survey of the live collection on 2026-08-17 found
-- **not one of them written on any of the thirteen documents**, and a grep found
-- no reader outside the schema file that declares them. They are aspirations, and
-- giving each one a column would migrate an intention rather than data — then
-- freeze it in DDL, where the next reader cannot tell the difference between a
-- field that is empty and a field that was never real.
--
-- The reverse case exists too, and is the reason the survey ran at all: three
-- fields are *stored* and appear in no schema — `isOnboarded` (2 docs),
-- `rssFeedUrl` (1, null) and `unreadMessageCount` (1, 0). They are dropped. A
-- column mapping is only trustworthy if it was checked against the store in both
-- directions.
ALTER TABLE users
    -- '' is the unonboarded marker, NOT a null-in-disguise: `ensureUserStub`
    -- writes it on purpose and `(dashboard)/layout` redirects to /onboard on
    -- `!profile.handle`. Preserved verbatim rather than normalised to NULL,
    -- because a normalisation here is a silent behaviour change in the one gate
    -- that decides whether a user sees onboarding.
    ADD COLUMN IF NOT EXISTS handle                text,
    ADD COLUMN IF NOT EXISTS display_name          text,
    ADD COLUMN IF NOT EXISTS bio                   text,
    ADD COLUMN IF NOT EXISTS avatar_url            text,
    ADD COLUMN IF NOT EXISTS website               text,
    ADD COLUMN IF NOT EXISTS usage_intent          text,
    -- Up to 5 `{label, url}` pairs. jsonb rather than a child table: the array
    -- is read and written whole by `PATCH /users/me`, is bounded at five by
    -- `UpdateProfileRequestSchema`, and is never queried into.
    ADD COLUMN IF NOT EXISTS links                 jsonb,
    -- Accepted by `PATCH /users/me` and surfaced on the self profile. NOT the
    -- Firebase Auth email — that is a different field on a different record,
    -- and only `vox-pop-master` has one. The backfill merges both sources.
    ADD COLUMN IF NOT EXISTS email                 text,
    -- E.164. **This is the column that replaces `getUserByPhoneNumber`**, so it
    -- carries the uniqueness Firebase Auth used to enforce — see the partial
    -- index below.
    ADD COLUMN IF NOT EXISTS phone_number          text,
    -- Federated-handle domain. Nothing reads it; kept because five rows hold a
    -- value ('voxpop.com') that disagrees with the schema's current default
    -- ('voxpop.audio'), and dropping the column would silently resolve that
    -- disagreement in the default's favour. No DEFAULT here for the same
    -- reason: `UserRecordSchema` already defaults it on read, and a second
    -- default in the DDL is a second opinion that can drift.
    ADD COLUMN IF NOT EXISTS domain                text,
    -- The linked AT Protocol identity, as two columns rather than one jsonb.
    -- `findUserByDid` was `where('bluesky.did', '==', did)` and is now an
    -- indexed equality on a real column; a jsonb blob would need an expression
    -- index to match. `removeBlueskyIdentity` nulls both, which is the
    -- structural version of Firestore's `FieldValue.delete()` — a disconnected
    -- account looks like one that never connected, rather than leaving a
    -- `{did: null}` shape every read path has to defend against.
    ADD COLUMN IF NOT EXISTS bluesky_handle        text,
    ADD COLUMN IF NOT EXISTS bluesky_did           text,
    ADD COLUMN IF NOT EXISTS show_bluesky_publicly boolean,
    ADD COLUMN IF NOT EXISTS is_verified           boolean,
    -- The three `stats` counters, flattened out of the Firestore map.
    --
    -- NOT NULL DEFAULT 0 even though nothing increments them: three of the
    -- thirteen documents omit `stats` entirely, so the Firestore read produced
    -- `stats: undefined` for those and `{0,0,0}` for the rest — a difference no
    -- caller can act on, because every one of them coalesces. Materialising the
    -- zeros makes the shape uniform instead of preserving an accident.
    ADD COLUMN IF NOT EXISTS stats_followers       integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS stats_following       integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS stats_prompts         integer NOT NULL DEFAULT 0,
    -- The tier provenance cluster, written only by `setUserTier`. No CHECK on
    -- `tier` or `tier_source`, matching `prompt_app_state.status`: the read
    -- validates with Zod and an unrecognised value must read as *invalid*
    -- rather than become a rejected write.
    --
    -- `tier` is NOT NULL DEFAULT 'free' because every gate in
    -- `docs/features.yaml` reads it and "absent" has always meant free. That is
    -- the one place a DDL default earns its keep: forgetting it grants paid
    -- access, which is the wrong direction to fail in.
    ADD COLUMN IF NOT EXISTS tier                  text NOT NULL DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS tier_source           text,
    ADD COLUMN IF NOT EXISTS tier_granted_at       timestamptz,
    ADD COLUMN IF NOT EXISTS tier_granted_by       text,
    -- 'active' | 'deactivated'. Soft delete: `deactivateUser` sets this and
    -- releases the handle, and the read path treats 'deactivated' as absent.
    -- No live document carries it today, so every backfilled row lands 'active'.
    ADD COLUMN IF NOT EXISTS status                text NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS deactivated_at        timestamptz;

-- One phone number, one identity. This is the invariant Firebase Auth enforced
-- for us and the reason `ensureUserForPhone` could promise that a voicemail and
-- a web OTP from the same number resolve to one uid.
--
-- Partial, because most rows have no number and NULLs do not collide in a plain
-- UNIQUE anyway — being explicit documents that "no number" is a normal state
-- rather than something waiting to be filled in.
--
-- **This index is load-bearing, not hygiene.** `findOrCreateAuthUserByPhone`
-- handled `auth/phone-number-already-exists` by re-reading, because the loser of
-- a create race wants the winner's uid. The Postgres port keeps that shape by
-- catching a unique violation on this index; without it, two concurrent calls
-- from one number mint two identities and the collapse is silent.
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_number_key
    ON users (phone_number) WHERE phone_number IS NOT NULL;

-- `findUserByDid` — the AT Proto sign-in path's first question, on every login.
-- Unique for the same reason as the phone number: a DID identifies one account,
-- and `setBlueskyIdentity` must not be able to fork one across two.
CREATE UNIQUE INDEX IF NOT EXISTS users_bluesky_did_key
    ON users (bluesky_did) WHERE bluesky_did IS NOT NULL;

-- `findProfileByHandleField` / `findProfileByUsernameField` — the legacy
-- fallbacks in `getUserProfileByHandle`, for documents that predate the
-- `handles` index. Partial on non-empty so the eight `''` rows stay out of it.
CREATE INDEX IF NOT EXISTS users_handle_idx
    ON users (handle) WHERE handle IS NOT NULL AND handle <> '';

-- ---------------------------------------------------------------------------
-- handles — the reservation index. PK = the handle.
-- ---------------------------------------------------------------------------
--
-- Firestore `handles/{handle}`, body `{ uid, createdAt }` — and for an
-- organization slug, `{ uid: 'system', orgId, createdAt }`.
--
-- ## Why there is no foreign key on `uid`, in 0005 either
--
-- `'system'` is not a user. `createOrganizationWithOwner` reserves an org's slug
-- in this same table under that literal, so the two namespaces cannot collide —
-- a user claiming a handle and an org claiming a slug contend for one row, which
-- is exactly the property that makes `GET /resolve/:handle` unambiguous.
--
-- An FK would reject that row. The alternatives — a nullable `uid` with a CHECK,
-- or a separate org-reservation table — both change what `resolveHandleOwner`
-- returns for an org-held handle, and it currently returns `'system'`, which the
-- availability check reads as "taken by someone who is not you". Making that
-- return NULL would report an org's slug as *available*. So the sentinel stays,
-- faithfully, and the FK does not happen here.
--
-- That is also half of why § 5 defers collapsing this table into `users.handle`:
-- there is no row in `users` for the org to point at.
CREATE TABLE IF NOT EXISTS handles (
    -- Lower-cased at the boundary by `getUserProfileByHandle`, exactly as the
    -- Firestore doc id was. Not `citext`: the folding rule lives in one place in
    -- the adapter today, and moving half of it into the column type would leave
    -- two rules to keep in agreement.
    handle     text PRIMARY KEY,
    -- The owning uid, or the literal `'system'` for an org reservation.
    uid        text        NOT NULL,
    -- Set only on an org reservation. `updateOrganization` compares it to decide
    -- whether a slug is held by *this* org (a no-op rename) or by another.
    org_id     text,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- `purgeOrphanedUser` and `deactivateUser` release a user's handle, and
-- `claimHandle` releases the previous one on a rename. All three know the
-- handle, so they hit the primary key — but the Wave 4 verify script and any
-- future "what does this user hold" question want the reverse direction.
CREATE INDEX IF NOT EXISTS handles_uid_idx ON handles (uid);

-- ---------------------------------------------------------------------------
-- organizations — the container. Nothing is scoped by it yet.
-- ---------------------------------------------------------------------------
--
-- Firestore `organizations/{orgId}`. `specs/organizations.md` is candid that the
-- container ships and nothing is scoped by it; this port changes neither fact.
--
-- ## `slug` is UNIQUE here, which it was not in Firestore
--
-- Uniqueness was real but enforced somewhere else: `createOrganizationWithOwner`
-- reserves the slug in `handles` inside the same transaction as the org write,
-- and `updateOrganization` moves that reservation on a rename. Both exist
-- precisely so two orgs cannot hold one slug.
--
-- 0001 argues against introducing invariants during a port ("how a migration
-- quietly starts rejecting writes that used to work"), and that argument is
-- about *new* rules. This is not new — it is the same rule, written where it
-- applies instead of one table over. The adapter maps SQLSTATE 23505 from either
-- constraint to `ConflictError`, so a collision still surfaces as a 409 rather
-- than a 500.
CREATE TABLE IF NOT EXISTS organizations (
    id                        text PRIMARY KEY,
    name                      text NOT NULL,
    slug                      text NOT NULL UNIQUE,
    avatar_url                text,
    website_url               text,
    description               text,
    -- No FK, and for the same reason as `handles.uid`: the one organization in
    -- production is owned by the literal `'system'`, which has no `users` row.
    owner_id                  text NOT NULL,
    domain                    text,
    domain_verified           boolean     NOT NULL DEFAULT false,
    -- A secret held server-side until DNS verification completes. Never
    -- projected into a view.
    domain_verification_token text,
    billing_email             text,
    -- The ORG's plan — not `users.tier` and not the call-forwarding number kind.
    -- Three unrelated fields share the name; see `docs/feature-gates.md`.
    tier                      text        NOT NULL DEFAULT 'free',
    stripe_customer_id        text,
    subscription_status       text,
    created_at                timestamptz NOT NULL
);

-- ---------------------------------------------------------------------------
-- organization_members — § 5's clearest single win.
-- ---------------------------------------------------------------------------
--
-- Firestore `organizations/{orgId}/members/{userId}`, read back by a
-- `collectionGroup('members')` query whenever anything needed "every membership
-- for this user". Here that is `WHERE uid = $1`.
--
-- Three things disappear with the collection group, and they are worth naming
-- because each was a hand-written defense:
--
--   1. **The path-vs-body `orgId` check.** The trigger took the org id from the
--      document path rather than the record body, because path segments are
--      structural and body fields are client-writable. `org_id` is the primary
--      key's first column; there is no second copy to disagree with.
--   2. **The grandparent-collection check.** `collectionGroup('members')`
--      matches every `members` subcollection anywhere in the database, so the
--      reader had to confirm the grandparent was `organizations` before trusting
--      an id. A table has no namesakes.
--   3. **The 1000-ref `getAll` chunking.** Resolving a user's orgs was N member
--      docs then a batched fetch of N org docs, chunked at Firestore's limit.
--      It is one join.
--
-- Column is `uid`, per § 5; the record calls it `userId` and the adapter's row
-- mapper is where the two meet.
CREATE TABLE IF NOT EXISTS organization_members (
    org_id    text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    uid       text        NOT NULL,  -- 0005 adds REFERENCES users(uid) ON DELETE CASCADE
    -- 'owner' | 'admin' | 'member'. Unconstrained for 0001's reason: the read
    -- maps an unrecognised role to "not a member" rather than throwing, and a
    -- CHECK would turn that tolerant read into a rejected write.
    role      text        NOT NULL,
    joined_at timestamptz NOT NULL,
    invited_by text,
    PRIMARY KEY (org_id, uid)
);

-- The reverse direction — "which orgs is this user in" — which the primary
-- key's leading column does not serve. This index *is* the collection group.
CREATE INDEX IF NOT EXISTS organization_members_uid_idx ON organization_members (uid);

-- ---------------------------------------------------------------------------
-- organization_invites — pending seats.
-- ---------------------------------------------------------------------------
--
-- Firestore `organizations/{orgId}/invites/{inviteId}`. Zero rows in production.
--
-- `expires_at` is enforced on read by the invite-acceptance route, and this
-- table is **not** swept: unlike Wave 3's credential tables, an expired invite is
-- a record of something a human did, and the org admin list is where it should
-- go on being visible. § 11's TTL argument is about unbounded credential growth,
-- which this is not.
CREATE TABLE IF NOT EXISTS organization_invites (
    id         text PRIMARY KEY,
    org_id     text        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    email      text        NOT NULL,
    role       text        NOT NULL,
    invited_by text        NOT NULL,
    status     text        NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
);

-- `getInviteById` is `(org_id, id)` — the PK serves the id half, and the org
-- scoping is the difference between "read an invite" and "read anyone's invite
-- if you can guess an id", the same point 0001 makes about `screening_rules`.
CREATE INDEX IF NOT EXISTS organization_invites_org_idx ON organization_invites (org_id);
