import {
    ConnectorConfigRecordSchema,
    type ConnectorConfigRecord,
    type ConnectorType,
} from 'shared/types/records';
import { ConflictError } from 'shared/errors';
import type { ConnectorConfigDependencies } from '@vox-pop/hosted/ports/connector-config-dependencies';
import { getSql } from '../../../lib/neon.js';
import { logger } from '../../../lib/logger.js';

/**
 * Postgres `ConnectorConfigDependencies` binding — the Postgres half of
 * `adapters/outbound/firebase/connector-config-dependencies.ts`.
 *
 * Firestore stored these at `connector_configs/{ownerId}/items/{connectorType}`;
 * the two-level path was only ever a composite key, and here it is one:
 * `PRIMARY KEY (owner_id, connector_type)`.
 *
 * Still pure envelope CRUD. The BFF does not interpret the opaque `settings`
 * blob and never stores raw secrets — `secret_ref` is a pointer into a secret
 * store. See `specs/archive/plan-b-connector-boundaries.md`.
 */

/** The stored row, before it is turned back into a record. */
type ConfigRow = {
    connector_type: string;
    owner_id: string;
    settings: Record<string, unknown>;
    secret_ref: string | null;
    enabled: boolean;
    status: Record<string, unknown>;
    created_at: Date;
    updated_at: Date;
};

/** `pg` and PGlite both surface SQLSTATE on `.code`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
    return (
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: string }).code === UNIQUE_VIOLATION
    );
}

function rowToRecord(row: ConfigRow): unknown {
    return {
        connectorType: row.connector_type,
        ownerId: row.owner_id,
        settings: row.settings,
        secretRef: row.secret_ref,
        enabled: row.enabled,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export const postgresConnectorConfigDependencies: ConnectorConfigDependencies = {
    async getConfig(ownerId: string, connectorType: ConnectorType): Promise<ConnectorConfigRecord | null> {
        if (!ownerId || !ownerId.trim()) return null;

        const rows = (await getSql()`
            SELECT connector_type, owner_id, settings, secret_ref, enabled, status, created_at, updated_at
            FROM connector_configs
            WHERE owner_id = ${ownerId} AND connector_type = ${connectorType}
        `) as ConfigRow[];
        const row = rows[0];
        if (!row) return null;

        // Runtime-validate the stored row, exactly as the Firebase binding
        // validated the document. Surfaces schema drift at the API boundary
        // instead of leaking malformed data to callers; a partial / migrating
        // row reads as "no config" rather than throwing. Log the failure —
        // otherwise a present-but-invalid row silently 404s, which is hard to
        // distinguish from "no config" when debugging.
        //
        // This is *more* load-bearing under Postgres, not less: `status` and
        // `settings` are `jsonb`, so a round trip through the database turns
        // every `Date` inside them into an ISO string. `TimestampSchema` accepts
        // both, which is why that is a non-event — but it is a non-event
        // because something checks.
        const parsed = ConnectorConfigRecordSchema.safeParse(rowToRecord(row));
        if (!parsed.success) {
            logger.error(
                { err: parsed.error, ownerId, connectorType },
                'Connector config failed schema validation (drift or corruption) — returning null',
            );
            return null;
        }
        return parsed.data;
    },

    /**
     * Idempotent full write — overwrites any existing config for this (owner, type).
     *
     * Migration 0007 made the telephony routing numbers unique, so this is the
     * statement that can now lose a race for one: two accounts claiming the
     * same forwarded number, which is never legitimate and used to be settled
     * by whichever row `LIMIT 1` happened to return on the reverse lookup.
     * `ConflictError` rather than a bare 23505, so the caller gets a 409 that
     * names the problem instead of a 500 that does not.
     */
    async saveConfig(record: ConnectorConfigRecord): Promise<void> {
        try {
            await getSql()`
            INSERT INTO connector_configs
                (owner_id, connector_type, settings, secret_ref, enabled, status, created_at, updated_at)
            VALUES (
                ${record.ownerId},
                ${record.connectorType},
                ${JSON.stringify(record.settings)}::jsonb,
                ${record.secretRef ?? null},
                ${record.enabled},
                ${JSON.stringify(record.status)}::jsonb,
                ${record.createdAt},
                ${record.updatedAt}
            )
            ON CONFLICT (owner_id, connector_type) DO UPDATE
                SET settings   = EXCLUDED.settings,
                    secret_ref = EXCLUDED.secret_ref,
                    enabled    = EXCLUDED.enabled,
                    status     = EXCLUDED.status,
                    created_at = EXCLUDED.created_at,
                    updated_at = EXCLUDED.updated_at
            `;
        } catch (err) {
            if (isUniqueViolation(err)) {
                throw new ConflictError('That phone number is already in use by another account');
            }
            throw err;
        }
    },

    /**
     * Apply a partial update to an existing config.
     *
     * ## Why the patch is a jsonb parameter and not a built SET clause
     *
     * The update is genuinely partial — `ConnectorConfigService` sends whichever
     * of `settings` / `secretRef` / `enabled` / `status` / `updatedAt` the caller
     * touched — and column names cannot be parameterized. The two usual answers
     * are both bad here: concatenating a SET clause is the string-building
     * `lib/neon.ts` warns against, and `COALESCE($n, column)` cannot tell "not
     * provided" from "explicitly set to null", which `secretRef` (nullable, and
     * meaningfully clearable) needs it to.
     *
     * So the patch travels as one `jsonb` parameter, and `?` (jsonb has-key)
     * answers the has-it-been-provided question per column. `JSON.stringify`
     * drops `undefined` values and keeps explicit `null`s, which is exactly the
     * distinction being preserved. One static statement, no built SQL, and no
     * column can be patched that is not named below — `connectorType`,
     * `ownerId` and `createdAt` are immutable by omission rather than by
     * convention.
     */
    async updateConfig(
        ownerId: string,
        connectorType: ConnectorType,
        updates: Partial<ConnectorConfigRecord>,
    ): Promise<void> {
        if (Object.keys(updates).length === 0) return;

        await getSql()`
            UPDATE connector_configs AS c
               SET settings   = CASE WHEN p.patch ? 'settings'  THEN p.patch -> 'settings'  ELSE c.settings   END,
                   secret_ref = CASE WHEN p.patch ? 'secretRef' THEN p.patch ->> 'secretRef' ELSE c.secret_ref END,
                   enabled    = CASE WHEN p.patch ? 'enabled'   THEN (p.patch ->> 'enabled')::boolean ELSE c.enabled END,
                   status     = CASE WHEN p.patch ? 'status'    THEN p.patch -> 'status'    ELSE c.status     END,
                   updated_at = CASE WHEN p.patch ? 'updatedAt' THEN (p.patch ->> 'updatedAt')::timestamptz ELSE c.updated_at END
              FROM (SELECT ${JSON.stringify(updates)}::jsonb AS patch) AS p
             WHERE c.owner_id = ${ownerId} AND c.connector_type = ${connectorType}
        `;
    },

    async deleteConfig(ownerId: string, connectorType: ConnectorType): Promise<void> {
        await getSql()`
            DELETE FROM connector_configs
            WHERE owner_id = ${ownerId} AND connector_type = ${connectorType}
        `;
    },

    now(): Date {
        return new Date();
    },
};
