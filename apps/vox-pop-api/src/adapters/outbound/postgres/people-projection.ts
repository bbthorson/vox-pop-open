import { getSql } from '../../../lib/neon.js';
import { logger } from '../../../lib/logger.js';
import type { PersonRollup } from '../../../lib/ports/people-projection.js';

/**
 * The People projection — "who has replied to my prompts", with an all-time
 * per-person rollup. The Postgres half of
 * `adapters/outbound/firebase/people-projection.ts`.
 *
 * Firestore stored it at `people/{ownerUid}/items/{personUid}`; here the pair is
 * `PRIMARY KEY (owner_uid, person_uid)`. Why the projection exists at all —
 * that the read it replaced recomputed the whole audience per page load, over
 * reply documents that are Antiphony posts now and no longer local — is argued
 * in the Firebase binding's header and is unaffected by where the rows live.
 */

/**
 * The stored row.
 *
 * Note what is *not* below: the Firebase binding's per-document check that
 * `totalReplies` is a number and `lastReplyAt` a string, skipping the row and
 * logging when it isn't. That guard exists because a Firestore document has no
 * declared shape and nothing stops a bad write from landing. Here the columns
 * are `integer NOT NULL` and `timestamptz NOT NULL`, so the malformed row it
 * defends against cannot be inserted — the check would be unreachable code
 * asserting something the database already enforces.
 */
type PeopleRow = {
    person_uid: string;
    total_replies: number;
    first_reply_at: Date;
    last_reply_at: Date;
};

/**
 * Record one reply against the audience rollup for `ownerUid`.
 *
 * ## One statement, where Firestore needed two round trips and a `catch`
 *
 * `firstReplyAt` must survive every reply after the first, and Firestore has no
 * "set only if absent" primitive — so the Firebase binding attempts `create()`,
 * catches gRPC ALREADY_EXISTS (code 6), re-throws anything else so a real
 * failure is not swallowed into a silent no-op, and only then falls through to
 * a merge-write carrying `FieldValue.increment`.
 *
 * `ON CONFLICT DO UPDATE` collapses all of that. `first_reply_at` is preserved
 * by simply *not appearing in the SET list*, which is the "set only if absent"
 * primitive Firestore lacked, and there is no error path to classify because
 * the conflict is not an error. Atomicity is unchanged and holds for the same
 * reason `FieldValue.increment` did: the read and the write are one statement,
 * so two concurrent replies from the same person cannot both read 4 and both
 * write 5.
 *
 * `last_reply_at` takes the caller's timestamp rather than `now()` — the caller
 * passes the reply's own time, and a reply written slightly after the fact
 * should rank by when it was made.
 */
export async function recordPersonReply(input: {
    ownerUid: string;
    personUid: string;
    at: Date;
}): Promise<void> {
    const { ownerUid, personUid, at } = input;
    await getSql()`
        INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at)
        VALUES (${ownerUid}, ${personUid}, 1, ${at}, ${at})
        ON CONFLICT (owner_uid, person_uid) DO UPDATE
            SET total_replies = people.total_replies + 1,
                last_reply_at = EXCLUDED.last_reply_at
    `;
}

/**
 * List an owner's audience, most-recently-active first.
 *
 * Returns rollups only — profile hydration is the caller's job so it can batch
 * it (`loadUserProfiles`) in one round trip. Keeping that join out of here is
 * what stops this becoming the N+1 the old path was, and it is as true over SQL
 * as it was over Firestore: the profiles are in `users`, which Wave 4 owns, and
 * joining to a table another wave is still migrating would couple the two.
 *
 * ## The cap is still a known limit, not a page
 *
 * There is no cursor. An owner with more than `limit` people gets their most
 * recently active `limit` and no indication the rest exist — survivable only
 * because the ordering is by recency, and because nobody is near 200. It stops
 * being survivable when manual contacts land, since those make the cap
 * reachable by ordinary use rather than by success
 * (`specs/future/contact-creation.md` § 9).
 *
 * The warning below is carried over deliberately. Postgres could answer the
 * "is there more" question exactly, with a `count(*)` or by reading `limit + 1`
 * rows — but doing that here would quietly convert a logged limitation into a
 * silently-handled one, and the point of the log is that the first creator to
 * hit the cap shows up in the logs while the cursor is still unbuilt.
 */
export async function listPeople(ownerUid: string, limit = 200): Promise<PersonRollup[]> {
    const rows = (await getSql()`
        SELECT person_uid, total_replies, first_reply_at, last_reply_at
        FROM people
        WHERE owner_uid = ${ownerUid}
        ORDER BY last_reply_at DESC
        LIMIT ${limit}
    `) as PeopleRow[];

    if (rows.length === limit) {
        // Exactly-at-limit is indistinguishable from over-limit without a
        // second read, so this over-reports by one full page — the right trade
        // for a warning nobody is expected to see yet.
        logger.warn(
            { ownerUid, limit },
            '[people-projection] audience hit the page cap; older people are being truncated',
        );
    }

    return rows.map((row) => ({
        personUid: row.person_uid,
        totalReplies: row.total_replies,
        // Back to ISO at this boundary — see `lib/ports/people-projection.ts`
        // for why the port's timestamps are strings and not `Date`s.
        firstReplyAt: row.first_reply_at.toISOString(),
        lastReplyAt: row.last_reply_at.toISOString(),
    }));
}
