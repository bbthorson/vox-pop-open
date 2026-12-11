/**
 * On-device SQLite schema (op-sqlite) — spec § 4.
 *
 * This is the local-first data core for the phone+contacts replacement. It is
 * NOT pure local-first: canonical ownership is split per category (spec § 3):
 *
 *   - `contacts`             → device is SOURCE OF TRUTH for raw contact fields
 *                              (name/number/avatar). Raw PII never becomes
 *                              canonical server-side (privacy posture § 7).
 *   - `crm_enrichment_mirror`→ MIRROR of `PersonEnrichmentRecord` (canonical:
 *                              the BFF's `/api/v1/people/{uid}/notes`, which
 *                              absorbed the standalone relationships service) —
 *                              notes/tags/label + server-owned lifecycle/score/
 *                              cadence. Offline edits queue in `outbox`.
 *   - `screening_cache`      → CACHE of `ScreeningRuleRecord` (canonical: BFF;
 *                              telephony evaluates it server-side at call time).
 *   - `inbox_cache`          → CACHE of voicemail/reply views + AI fields
 *                              (canonical: Antiphony + BFF app-enrichment).
 *   - `outbox`               → pending offline writes, flushed on connectivity.
 *   - `contacts_fts`         → FTS5 over name+notes+tags so the "Attic"
 *                              (archived contacts, hidden from the main list)
 *                              stays searchable.
 *
 * The SQLite schema is intentionally mobile-private — it does NOT live in
 * `@vox-pop/shared` (schema-placement rule, spec § 9). Only API-contract
 * request/response shapes are shared.
 *
 * Migrations are an ordered, append-only list. `SCHEMA_VERSION` is the count;
 * `runMigrations()` (db/client.ts) applies everything past `user_version`.
 */

/** One forward-only migration step. Never edit a shipped entry — append. */
interface Migration {
    /** 1-based version this migration brings the DB up to. */
    readonly version: number;
    /** Human label for logs. */
    readonly label: string;
    /** Statements executed in a single transaction, in order. */
    readonly statements: readonly string[];
}

export const MIGRATIONS: readonly Migration[] = [
    {
        version: 1,
        label: 'initial-local-core',
        statements: [
            // --- contacts: source of truth for raw contact fields -----------
            `CREATE TABLE IF NOT EXISTS contacts (
                id                  TEXT PRIMARY KEY NOT NULL,   -- uuid
                name                TEXT NOT NULL DEFAULT '',
                phone_e164          TEXT,
                phone_hash          TEXT,                        -- HMAC(e164); only this leaves the device
                avatar_uri          TEXT,
                lifecycle_status    TEXT NOT NULL DEFAULT 'active'
                                        CHECK (lifecycle_status IN ('active','dormant','archived')),
                last_interaction_ts INTEGER,                     -- epoch ms; cached from backend
                cadence_days        INTEGER,                     -- desired days between contact
                relationship_score  REAL,                        -- backend-computed decay score (cached)
                target_uid          TEXT,                        -- resolved VoxPop uid, nullable
                updated_at          INTEGER NOT NULL DEFAULT 0   -- epoch ms; drives LWW
            )`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_lifecycle ON contacts (lifecycle_status)`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_target_uid ON contacts (target_uid)`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_phone_e164 ON contacts (phone_e164) WHERE phone_e164 IS NOT NULL`,

            // --- crm_enrichment_mirror: mirror of relationships-service record
            // keyed by target_uid. lifecycle/score/cadence/last_interaction are
            // server-owned; notes/tags are locally editable (queued via outbox).
            `CREATE TABLE IF NOT EXISTS crm_enrichment_mirror (
                target_uid          TEXT PRIMARY KEY NOT NULL,
                notes               TEXT,
                tags                TEXT,                        -- JSON array
                lifecycle_status    TEXT,                        -- server-owned
                relationship_score  REAL,                        -- server-owned
                cadence_days        INTEGER,                     -- server-owned
                last_interaction_ts INTEGER,                     -- server-owned
                updated_at          INTEGER NOT NULL DEFAULT 0
            )`,

            // --- screening_cache: local cache of ScreeningRuleRecord (BFF canon)
            `CREATE TABLE IF NOT EXISTS screening_cache (
                id           TEXT PRIMARY KEY NOT NULL,
                owner_id     TEXT NOT NULL,
                e164         TEXT NOT NULL,
                label        TEXT,
                action       TEXT NOT NULL CHECK (action IN ('allow','screen')),
                source       TEXT NOT NULL CHECK (source IN ('manual','contact-sync','callback')),
                expires_at   INTEGER,                            -- epoch ms; NULL = permanent
                created_at   INTEGER NOT NULL DEFAULT 0,
                updated_at   INTEGER NOT NULL DEFAULT 0
            )`,
            `CREATE INDEX IF NOT EXISTS idx_screening_e164 ON screening_cache (e164)`,

            // --- inbox_cache: local cache of voicemail/reply views + AI fields
            `CREATE TABLE IF NOT EXISTS inbox_cache (
                id             TEXT PRIMARY KEY NOT NULL,        -- reply post id
                prompt_id      TEXT,
                caller_uid     TEXT,
                caller_label   TEXT,                             -- resolved contact name, if known
                audio_url      TEXT,
                duration_ms    INTEGER,
                transcript     TEXT,
                summary        TEXT,
                is_unread      INTEGER NOT NULL DEFAULT 1,       -- 0/1
                created_at     INTEGER NOT NULL DEFAULT 0,
                updated_at     INTEGER NOT NULL DEFAULT 0
            )`,
            `CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox_cache (created_at DESC)`,

            // --- outbox: pending offline writes, flushed on connectivity ------
            `CREATE TABLE IF NOT EXISTS outbox (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                entity      TEXT NOT NULL,                       -- 'crm_enrichment' | 'screening' | 'inbox' ...
                op          TEXT NOT NULL,                       -- 'upsert' | 'delete'
                entity_id   TEXT NOT NULL,                       -- target row key
                payload     TEXT NOT NULL,                       -- JSON
                created_at  INTEGER NOT NULL DEFAULT 0,
                attempts    INTEGER NOT NULL DEFAULT 0,
                last_error  TEXT
            )`,
            `CREATE INDEX IF NOT EXISTS idx_outbox_created ON outbox (created_at)`,

            // --- contacts_fts: FTS5 over name+notes+tags (the Attic stays
            // searchable). External-content table backed by `contacts` +
            // `crm_enrichment_mirror`; kept in sync by services/contacts.ts on
            // write (spec § 5). Requires the op-sqlite `fts5:true` build flag
            // (app.json plugin config).
            `CREATE VIRTUAL TABLE IF NOT EXISTS contacts_fts USING fts5(
                contact_id UNINDEXED,
                name,
                notes,
                tags,
                tokenize = 'unicode61'
            )`,
        ],
    },
    {
        version: 2,
        label: 'inbox-status-column',
        statements: [
            // The inbox's view filter (unread / live / archived / all) is a
            // (status × readStatus) pair, and the cache is the render source for
            // BOTH — so `status` has to be a column here or the archived views
            // could only ever be answered by the network, which would make them
            // the one part of the inbox that goes blank offline.
            //
            // No CHECK constraint, unlike `screening_cache.action`: SQLite's
            // ALTER TABLE ADD COLUMN is fussy about what constraints it accepts,
            // and the value is already pinned by a Zod enum at the wire boundary
            // (`ReplyWireSchema.status`), which is the only writer.
            `ALTER TABLE inbox_cache ADD COLUMN status TEXT NOT NULL DEFAULT 'live'`,
            // Every filtered feed read is `WHERE status = ? ORDER BY created_at
            // DESC`, so the compound index covers the sort as well as the filter.
            `CREATE INDEX IF NOT EXISTS idx_inbox_status_created ON inbox_cache (status, created_at DESC)`,
        ],
    },
    {
        version: 3,
        label: 'inbox-per-reply-actions',
        statements: [
            // The prompt owner's private notes on a voicemail, editable on the
            // device. Same reason `status` became a column in v2: the notes
            // field renders from the cache, so without this it would be blank
            // offline and would flash empty on every open.
            `ALTER TABLE inbox_cache ADD COLUMN notes TEXT`,
            // JSON array of the LOCALLY-OWNED columns on this row holding a
            // local write the server has not confirmed yet; NULL means every
            // value came from a pull.
            //
            // v2 could call `status` server-owned and `is_unread` locally
            // decided, and hard-code that split in `upsertCached`. Adding an
            // archive affordance to the device breaks the split: `status` is now
            // *both*, depending on whether a local write is outstanding. That is
            // what this column resolves — see `services/inbox-cache.ts` for the
            // rule and why it replaced the hard-coded carve-out.
            `ALTER TABLE inbox_cache ADD COLUMN local_dirty TEXT`,
        ],
    },
    {
        version: 4,
        label: 'crm-mirror-display-name',
        statements: [
            // The viewer's own label for a person — `PersonEnrichmentRecord
            // .displayName`, served by `GET /people/{uid}/notes` beside notes and
            // tags. v1 modelled the mirror before that field existed, so the
            // Relationships screen had nowhere to keep it and the name would
            // have been the one piece of a person's CRM state that vanished
            // offline (and, worse, reverted on screen while its outbox write was
            // still queued).
            //
            // Empty string and NULL both mean "no label", matching the record's
            // own contract — a cleared field arrives from the merge-write as ''.
            `ALTER TABLE crm_enrichment_mirror ADD COLUMN display_name TEXT`,
        ],
    },
    {
        // v5, not v4. This landed as v4 on its own branch while #849 shipped a
        // different v4 to master, and the merge would have produced two entries
        // claiming the same version. That is not a cosmetic clash: `runMigrations`
        // reads `user_version` ONCE and skips every `migration.version <= current`,
        // so on a device that had already applied #849's v4 this one would be
        // silently skipped forever — `app_flags` would never exist, the gate's
        // flag reads would fail closed, and onboarding would re-show on every
        // launch. Fresh installs would have been fine, which is exactly what
        // would have kept it out of sight.
        version: 5,
        label: 'app-flags',
        statements: [
            // A tiny device-local key/value table for facts about THIS install
            // that no server row can answer. The first (and so far only) one is
            // "has this device already run first-run onboarding for uid X".
            //
            // That has to be local, and it is worth saying why, because the
            // obvious instinct is a server flag. AT-Proto sign-in *derives* a
            // handle and a display name for every new account
            // (`system-atproto-signin.ts` → `claimHandleForNewUser`), so the
            // server cannot tell "brand new account" from "account that chose
            // this handle deliberately" — by the time `GET /users/me` answers,
            // both look identical. The device is the only party that knows
            // whether it has ever shown the flow.
            //
            // SQLite rather than AsyncStorage specifically because op-sqlite is
            // synchronous over JSI: `app/index.tsx` can read this during the
            // render that decides where to send the user, so there is no
            // additional async state to spin on and no window in which the
            // wrong destination could paint. An AsyncStorage read would be a
            // promise, and a promise there is a frame of inbox.
            `CREATE TABLE IF NOT EXISTS app_flags (
                key         TEXT PRIMARY KEY NOT NULL,
                value       TEXT NOT NULL,
                updated_at  INTEGER NOT NULL DEFAULT 0
            )`,
        ],
    },
    {
        version: 6,
        label: 'contact-local-notes',
        statements: [
            // Notes on a contact who is NOT on Vox Pop.
            //
            // `crm_enrichment_mirror` is keyed by `target_uid` because that is
            // what the BFF's `/people/{targetUid}/notes` document is keyed by —
            // which left most of an imported address book unable to hold a note
            // at all, since `contacts.target_uid` stays null until the discovery
            // directory resolves it (§ 7, opt-in and unbuilt). "You may not
            // write anything about this person" is not a defensible answer in a
            // contacts app.
            //
            // So notes have two homes, and which one owns a contact is decided
            // by whether that contact has an account — the same canonical split
            // § 3 applies to everything else:
            //
            //   target_uid IS NULL  → `contacts.notes` is CANONICAL. There is no
            //                         server-side person to attach the note to,
            //                         so it is device-owned like the name and
            //                         number beside it.
            //   target_uid present  → `crm_enrichment_mirror.notes` is the
            //                         mirror of the canonical CRM record, and
            //                         `contacts.notes` is NULL.
            //
            // Exactly one of the two is ever populated, which is what keeps
            // "where do I read the note from" a question with one answer.
            // `services/contacts.ts` `resolveTargetUid` is the one transition
            // between them, and it moves the text rather than copying it.
            `ALTER TABLE contacts ADD COLUMN notes TEXT`,
        ],
    },
    {
        version: 7,
        label: 'contact-local-tags',
        statements: [
            // Tags for a contact who is NOT on Vox Pop — the same split v6 made
            // for notes, for the same reason and with the same invariant
            // (exactly one home populated per contact). "Plumber" and "school
            // run" are useful labels whether or not the person happens to have
            // an account, and a tag editor that greys itself out for most of the
            // address book is not worth having.
            //
            // JSON array, matching `crm_enrichment_mirror.tags`, so the two
            // homes store the same shape and `contacts_fts` indexes one blob
            // either way.
            `ALTER TABLE contacts ADD COLUMN tags TEXT`,
        ],
    },
    {
        version: 8,
        label: 'inbox-ai-scores',
        statements: [
            // The reply's AI scores, which the voicemail detail renders as
            // chips beside the transcript (the parity gap with web's
            // `ReplyDetailPanel` Insights section). Same reason `status` and
            // `notes` became columns: the detail renders from the cache, so
            // anything not stored here is blank offline.
            //
            // Server-owned and never written on the device, so a pull simply
            // overwrites them. Rows cached before this migration read NULL until
            // the next feed pull refills them, which renders as "no scores yet":
            // the same thing the screen shows before Clef has scored a reply.
            // No CHECK constraints, for the reason v2 gives: the wire enum in
            // `ReplyWireSchema` is the only writer.
            `ALTER TABLE inbox_cache ADD COLUMN sentiment TEXT`,
            `ALTER TABLE inbox_cache ADD COLUMN energy_level TEXT`,
            `ALTER TABLE inbox_cache ADD COLUMN engagement_score REAL`,
        ],
    },
];

/** Highest migration version defined — the target `user_version`. */
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export const DB_NAME = 'voxpop.db';
