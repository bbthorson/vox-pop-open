import { getAdminDb } from '../../../lib/firebase-admin.js';
import { SipEnrichmentSchema } from 'shared/types/records';
import { logger } from '../../../lib/logger.js';

/**
 * SIP enrichment read — `users/{uid}/enrichment/sip`.
 *
 * Extracted from `adapters/inbound/rest/users-channels.ts`, which was reaching
 * into Firestore inline for the one field the channels projection needs
 * (`docs/tech-debt.md` § Architecture Drift #7).
 *
 * The channels read-model treats a provisioned SIP address as making the
 * inbound phone channel reachable on its own, independent of the call-
 * forwarding toggle — so "does a valid SIP enrichment exist" is the whole
 * question this answers.
 */

/**
 * True when the viewer has a SIP enrichment that parses.
 *
 * Swallows read failures into `false` rather than throwing: this feeds an
 * aggregate over several independent sources, and one failing source should
 * degrade its own channel to "unconfigured" instead of 500-ing the whole
 * endpoint. A doc that exists but fails `SipEnrichmentSchema` is likewise
 * false — a half-written enrichment is not a reachable address.
 */
export async function hasSipEnrichment(uid: string): Promise<boolean> {
    try {
        const snap = await getAdminDb()
            .collection('users')
            .doc(uid)
            .collection('enrichment')
            .doc('sip')
            .get();
        if (!snap.exists) return false;
        return SipEnrichmentSchema.safeParse(snap.data()).success;
    } catch (err) {
        logger.warn({ err, uid }, '[users/me/channels] SIP enrichment read failed');
        return false;
    }
}
