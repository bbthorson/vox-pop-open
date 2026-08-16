import { SipEnrichmentSchema } from 'shared/types/records';
import { getSql } from '../../../lib/neon.js';
import { logger } from '../../../lib/logger.js';

/**
 * SIP enrichment read — Postgres `user_sip`. The Postgres half of
 * `adapters/outbound/firebase/user-sip-enrichment.ts`.
 *
 * > **A correction to the plan, not to the code.**
 * > `specs/future/cloudflare-migration.md` § 5 maps this to
 * > `users/{uid}/private_data/sip`. The Firestore adapter has always read
 * > `users/{uid}/enrichment/sip`. The code is right and the mapping table is
 * > wrong; the backfill reads the real path. Recorded here because a
 * > silently-corrected mapping is exactly how the *next* reader of § 5 gets it
 * > wrong too.
 */

/**
 * True when the viewer has a SIP enrichment that parses.
 *
 * Both of the Firestore version's tolerances are preserved, and both are
 * load-bearing for the caller (`users-channels.ts` aggregates several
 * independent sources into one read-model):
 *
 *  - **A read failure degrades to `false`, it does not throw.** One unavailable
 *    source should make its own channel read as unconfigured, not 500 the whole
 *    endpoint. This matters more now, not less: during Phase C a Postgres
 *    outage is a new failure mode this endpoint did not previously have.
 *  - **A row that fails `SipEnrichmentSchema` is also `false`.** A half-written
 *    enrichment is not a reachable address.
 */
export async function hasSipEnrichment(uid: string): Promise<boolean> {
    try {
        const rows = await getSql()`
            SELECT sip_uri, sip_username, sip_secret, provider
            FROM user_sip
            WHERE uid = ${uid}
        `;
        const row = rows[0];
        if (!row) return false;

        // Validated rather than trusted, for the same reason the Firestore
        // version validated the document: the columns are `NOT NULL` but
        // `provider` deliberately carries no CHECK constraint (see the DDL), so
        // "the row exists" and "the enrichment is usable" are still different
        // questions.
        return SipEnrichmentSchema.safeParse({
            sipUri: row.sip_uri,
            sipUsername: row.sip_username,
            sipSecret: row.sip_secret,
            provider: row.provider,
        }).success;
    } catch (err) {
        logger.warn({ err, uid }, '[users/me/channels] SIP enrichment read failed');
        return false;
    }
}
