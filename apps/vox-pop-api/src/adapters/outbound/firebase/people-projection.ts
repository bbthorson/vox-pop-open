import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';

/**
 * The People projection (Stream 4 F5) — "who has replied to my prompts",
 * with an all-time per-person rollup.
 *
 * ## Why this exists as a projection at all
 *
 * The surface it replaces (`FeedService.getPeopleList`, core-api) **recomputed
 * the entire audience on every page load**: fetch up to 100 prompts, fetch every
 * reply to all of them, aggregate repliers in memory. That is O(prompts × replies)
 * per render, and it only worked because the reply documents lived in the same
 * database.
 *
 * They don't anymore. Replies are Antiphony posts now, so the old read path has
 * nothing local to scan — and the Cloud Function that maintained the partial
 * `users/{uid}/repliers/{authorId}` doc (`trackNewReplier`) fires on
 * `replies/{replyId}` writes that no longer happen. Porting the recompute would
 * have carried an O(N) read onto a data model whose documents are gone.
 *
 * So: maintain the rollup **at write time** instead. Every reply write already
 * flows through this BFF — the user path (`POST /replies`) and telephony's
 * system path (`POST /system/replies`) share `createReplyOrchestrated` — which
 * makes the write path the one place that sees every reply exactly once. The
 * read then becomes a single indexed query.
 *
 * ## Storage
 *
 * `people/{ownerUid}/items/{personUid}` — one doc per (audience owner, replier).
 * Scoped under the owner so a read is a single collection query, and so one
 * user's audience is structurally unable to leak into another's.
 *
 * Keyed by the replier's **uid**, which is exactly what `getPeopleList` keyed on
 * (`repliersMap.get(authorId)`), so the `EnrichedReplier` contract is unchanged.
 * Cross-channel identity merging (phone ↔ uid) is a separate concern, owned by
 * the per-viewer enrichment tier (`enrichments/people/items`, served by the same
 * `/api/v1/people` routes); deliberately not smuggled in here.
 *
 * ## No backfill
 *
 * The legacy content is being nuked (F6), so this projection starts empty and
 * fills correctly from the first reply written through the BFF. There is no
 * dual-read window and nothing to reconcile.
 */

export interface PersonRollup {
    personUid: string;
    totalReplies: number;
    firstReplyAt: string;
    lastReplyAt: string;
}

function peopleCollection(ownerUid: string) {
    return getAdminDb().collection('people').doc(ownerUid).collection('items');
}

/**
 * Record one reply against the audience rollup for `ownerUid`.
 *
 * Uses `FieldValue.increment` + a merge-set rather than a read-modify-write
 * transaction: increment is atomic server-side, so concurrent replies from the
 * same person can't lose a count, and no contention is created on the doc.
 *
 * `firstReplyAt` must NOT be clobbered on subsequent replies, and there is no
 * "set only if absent" primitive — so it goes in via `create()`-then-fallback:
 * we attempt the first-write path, and on ALREADY_EXISTS fall through to the
 * increment. That keeps first/last honest without a transaction round trip.
 */
export async function recordPersonReply(input: {
    ownerUid: string;
    personUid: string;
    at: Date;
}): Promise<void> {
    const { ownerUid, personUid, at } = input;
    const iso = at.toISOString();
    const ref = peopleCollection(ownerUid).doc(personUid);

    try {
        // First reply from this person: seed both timestamps.
        await ref.create({
            personUid,
            totalReplies: 1,
            firstReplyAt: iso,
            lastReplyAt: iso,
        });
        return;
    } catch (err) {
        // ALREADY_EXISTS (gRPC code 6) is the expected path for a repeat
        // replier — anything else is a real failure and must not be swallowed
        // into a silent no-op.
        //
        // Optional chaining because `throw` accepts any value: a thrown null or
        // a non-object would otherwise crash on the property access *inside the
        // catch*, replacing the real error with a meaningless TypeError.
        const code = (err as { code?: number } | null | undefined)?.code;
        if (code !== 6) throw err;
    }

    await ref.set(
        {
            personUid,
            totalReplies: FieldValue.increment(1),
            lastReplyAt: iso,
        },
        { merge: true },
    );
}

/**
 * List an owner's audience, most-recently-active first.
 *
 * Returns rollups only — profile hydration is the caller's job, so it can batch
 * it (`loadUserProfiles`) in one round trip rather than per person. Keeping the
 * join out of here is what stops this becoming the N+1 the old path was.
 *
 * ## The cap is a known limit, not a page
 *
 * There is no cursor: an owner with more than `limit` people gets their most
 * recently active `limit` and no indication the rest exist. That is survivable
 * only because the list is ordered by recency — the people you'd notice missing
 * are the ones you last heard from — and because nobody is near 200 yet.
 *
 * It stops being survivable when manual contacts land, since those make the cap
 * reachable by ordinary use rather than by success
 * (`specs/future/contact-creation.md` § 9). Until then the truncation is at
 * least *observable*: hitting the cap logs, so the first creator to reach it
 * shows up in the logs rather than silently losing rows.
 */
export async function listPeople(ownerUid: string, limit = 200): Promise<PersonRollup[]> {
    const snap = await peopleCollection(ownerUid)
        .orderBy('lastReplyAt', 'desc')
        .limit(limit)
        .get();

    if (snap.docs.length === limit) {
        // Exactly-at-limit is indistinguishable from over-limit without a
        // second read, so this over-reports by one full page. That's the right
        // trade for a warning nobody is expected to see yet.
        logger.warn(
            { ownerUid, limit },
            '[people-projection] audience hit the page cap; older people are being truncated',
        );
    }

    const rollups: PersonRollup[] = [];
    for (const doc of snap.docs) {
        const d = doc.data();
        // Defensive: a drifted doc reads as absent rather than throwing, matching
        // the posture in reply-app-enrichment-firebase.ts.
        if (typeof d.totalReplies !== 'number' || typeof d.lastReplyAt !== 'string') {
            logger.error({ ownerUid, docId: doc.id }, '[people-projection] malformed rollup; skipping');
            continue;
        }
        rollups.push({
            personUid: doc.id,
            totalReplies: d.totalReplies,
            firstReplyAt: typeof d.firstReplyAt === 'string' ? d.firstReplyAt : d.lastReplyAt,
            lastReplyAt: d.lastReplyAt,
        });
    }
    return rollups;
}
