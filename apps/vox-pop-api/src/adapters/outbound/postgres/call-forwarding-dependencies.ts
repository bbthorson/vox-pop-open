import type { CallForwardingDependencies } from '@vox-pop/hosted/ports/call-forwarding-dependencies';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows } from '../../../lib/sql-rows.js';

/**
 * Postgres `CallForwardingDependencies` binding — the Postgres half of
 * `adapters/outbound/firebase/call-forwarding-dependencies.ts`. The telephony
 * SIP reverse-index lookups behind `/api/v1/call-forwarding`.
 *
 * ## This adapter owns no table
 *
 * `specs/future/cloudflare-migration.md` § 6 lists it as "(shares `items`;
 * confirm ownership during the port)". Confirmed: it owns nothing. Plan B B3'
 * retired the per-user call-forwarding config, and the data has lived on the
 * connector-config primitive at `connector_configs/{uid}/items/telephony` ever
 * since — a store Wave 1 already ported. This adapter only ever *reads*, and it
 * reads someone else's rows. `migrations/0002` adds two expression indexes for
 * these two queries and no table.
 *
 * Two things follow, and the second is the one worth carrying forward:
 *
 *  1. There is nothing to backfill. Wave 1's backfill already moved this data.
 *  2. This adapter could not have shipped before Wave 1 did. § 6 grouped the
 *     waves by dependency and put it in Wave 2 anyway, because it was sized by
 *     line count rather than by what it reads — the one place that ordering is
 *     understated. It is harmless here only because Wave 1 landed first.
 *
 * ## What the collection-group query was actually doing
 *
 * Firestore had to `collectionGroup('items')`, which matches *every*
 * subcollection named `items` in the database — including
 * `enrichments/replies/items` and `enrichments/people/items`, both of which this
 * same wave ports. Nothing scoped the query to connector configs except the
 * `connectorType == 'telephony'` predicate happening to exclude them. That is a
 * correctness argument resting on a field name, and it would have broken the
 * first time an unrelated feature stored a document with that field under any
 * `items` collection anywhere.
 *
 * `FROM connector_configs` is scoped by construction. The uid also stops being
 * recovered by splitting a document path on '/' and taking the second segment.
 */
const OwnerRowSchema = z.object({ owner_id: z.string() });

/*
 * Both lookups skip an owner whose account is deactivated, so a call to that
 * person's forwarded or dedicated number no longer reaches their voicemail
 * (`specs/drafts/partner-readiness.md` § 0.4). A filter rather than a write to
 * `connector_configs`: the config is left exactly as it was, so an operator who
 * restores the account restores the routing with it. `NOT EXISTS` rather than a
 * join, so a config whose owner has no `users` row still routes as before.
 */

export const postgresCallForwardingDependencies: CallForwardingDependencies = {
    /**
     * Which uid has verified, enabled call-forwarding from this phone number.
     *
     * All four predicates are the Firestore query's, unchanged. Verification
     * state is connector-owned and lives in `status.data`; the user-authored
     * phone number and the routing fields are in `settings` — so two of them
     * read out of `jsonb` with `->>`, and `enabled` is a real column because
     * `connector_configs` promoted it to one.
     */
    async findUidByPhoneNumber(phoneNumber: string): Promise<string | null> {
        if (!phoneNumber || !phoneNumber.trim()) return null;

        const rows = parseRows(OwnerRowSchema, await getSql()`
            SELECT owner_id
            FROM connector_configs
            WHERE connector_type = 'telephony'
              AND settings ->> 'phoneNumber' = ${phoneNumber}
              AND status -> 'data' ->> 'verificationStatus' = 'verified'
              AND enabled = true
              AND NOT EXISTS (
                  SELECT 1 FROM users u
                  WHERE u.uid = connector_configs.owner_id AND u.status = 'deactivated'
              )
            LIMIT 1
        `);

        return rows[0]?.owner_id ?? null;
    },

    /**
     * Which uid owns this dedicated Vox Pop number.
     *
     * Note the missing `enabled` predicate — it is missing in the Firestore
     * binding too, and deliberately. A paid-tier user may have forwarding
     * switched off while Twilio is still routing calls to their dedicated
     * number; the IVR should answer "you've reached <user>, leave a message"
     * rather than fall through to a 404.
     *
     * Matches a dedicated number under either name: `numberKind` is the field,
     * `tier: 'paid'` its old name, which rows written before the rename carry
     * alone. The `tier` arm goes with the migration that rewrites those rows.
     */
    async findUidByDedicatedNumber(voxpopNumber: string): Promise<string | null> {
        if (!voxpopNumber || !voxpopNumber.trim()) return null;

        const rows = parseRows(OwnerRowSchema, await getSql()`
            SELECT owner_id
            FROM connector_configs
            WHERE connector_type = 'telephony'
              AND settings ->> 'voxpopNumber' = ${voxpopNumber}
              AND (settings ->> 'numberKind' = 'dedicated' OR settings ->> 'tier' = 'paid')
              AND status -> 'data' ->> 'verificationStatus' = 'verified'
              AND NOT EXISTS (
                  SELECT 1 FROM users u
                  WHERE u.uid = connector_configs.owner_id AND u.status = 'deactivated'
              )
            LIMIT 1
        `);

        return rows[0]?.owner_id ?? null;
    },
};
