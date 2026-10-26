import { MAX_EXTENSIONS } from '@vox-pop/shared/types/voicemail';
import { z } from 'zod';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows } from '../../../lib/sql-rows.js';
import {
    ExtensionTakenError,
    TooManyExtensionsError,
    type VoicemailRouting,
} from '../../../lib/ports/voicemail-routing.js';

/**
 * Voicemail routing — Postgres `user_app_state` + `voicemail_extensions`. The
 * Postgres half of `adapters/outbound/firebase/voicemail-routing.ts`.
 *
 * "Which prompt does a voicemail land on?" is app-layer by construction:
 * Antiphony knows about posts, not about phone extensions or which of your
 * posts a stranger reaches by default.
 *
 * ## The extensions map became a table, and that is the point
 *
 * The Firestore binding held `voicemail.extensions` as a `digits → postId` map
 * on the owner's document, and its long header defends that choice against the
 * obvious alternative (`prompt_app_state/{postId}.extension`), which in
 * Firestore would have needed a reverse query, a composite index, and a
 * transaction just to hold "one extension, one prompt".
 *
 * **Every one of those objections is a Firestore objection.** In Postgres the
 * reverse query is an index scan, and both invariants are unique constraints:
 *
 *  - `PRIMARY KEY (uid, extension)` — an extension addresses one prompt.
 *  - `UNIQUE (uid, post_id)` — a prompt answers to at most one extension.
 *
 * So the transaction below no longer *enforces* anything. It is there only to
 * make the move (drop the old code, add the new one) atomic. The rules
 * themselves are now things the database will not let us violate, rather than
 * things this file has to remember to check — which is the same win § 5 records
 * for organization membership.
 *
 * The constraint the map existed to satisfy survives untouched: the IVR still
 * reads the whole menu — default plus every extension — in ONE round trip.
 */

export { EXTENSION_PATTERN } from '@vox-pop/shared/types/voicemail';
export {
    ExtensionTakenError,
    TooManyExtensionsError,
} from '../../../lib/ports/voicemail-routing.js';

/**
 * The whole routing state for one owner, in one statement.
 *
 * Two scalar subqueries rather than a join-and-group, because the two halves
 * answer independently: an owner can have extensions and no pinned default, or
 * a pinned default and no extensions, and a `LEFT JOIN … GROUP BY` has to be
 * read carefully to confirm it handles both. `COALESCE(…, '{}')` is what makes
 * "no extensions" an empty map instead of a null the caller has to remember to
 * check — the caller is the IVR, on a live phone call.
 */
const RoutingRowSchema = z.object({
    default_prompt_id: z.string().nullable(),
    extensions: z.record(z.string(), z.string()),
});

export async function getVoicemailRouting(uid: string): Promise<VoicemailRouting> {
    const rows = parseRows(RoutingRowSchema, await getSql()`
        SELECT
            (SELECT default_prompt_id FROM user_app_state WHERE uid = ${uid}) AS default_prompt_id,
            COALESCE(
                (SELECT jsonb_object_agg(extension, post_id)
                 FROM voicemail_extensions WHERE uid = ${uid}),
                '{}'::jsonb
            ) AS extensions
    `);

    const row = rows[0];
    return {
        // `undefined`, not `null`: the port spells "no pin" as an absent field,
        // and `system-voicemail.ts` branches on it to reach the newest-prompt
        // fallback.
        defaultPromptId: row?.default_prompt_id ?? undefined,
        extensions: row?.extensions ?? {},
    };
}

/**
 * Point (or unpoint) the default voicemail target.
 *
 * Passing null clears it, which reverts to the newest-prompt fallback rather
 * than disabling voicemail — there is no "reject all calls" state here, that's
 * screening's job. Firestore needed `FieldValue.delete()` to express that;
 * here the column is simply nullable and `null` is the value.
 */
export async function setDefaultPrompt(uid: string, postId: string | null): Promise<void> {
    await getSql()`
        INSERT INTO user_app_state (uid, default_prompt_id)
        VALUES (${uid}, ${postId})
        ON CONFLICT (uid) DO UPDATE
            SET default_prompt_id = EXCLUDED.default_prompt_id,
                updated_at        = now()
    `;
}

/** SQLSTATE for `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: string }).code === UNIQUE_VIOLATION;
}

/**
 * Assign `extension` to `postId`, or clear this prompt's extension with null.
 *
 * ## Why this is the one Wave 1 adapter that uses `getPool()`
 *
 * `lib/neon.ts` names `refresh-tokens.ts` and `user-identity-write.ts` as the
 * interactive-transaction cases and says most of § 6 is `getSql()` work. This
 * is a third: the cap check reads a count and then decides whether to insert,
 * and a decision that depends on an earlier statement's *result* is precisely
 * what `sql.transaction([…])` cannot express, because its statement list is
 * fixed before the first one runs.
 *
 * ## The shape, and why there is no read-modify-write
 *
 * The Firestore version read the whole map, filtered it in JavaScript, checked
 * both invariants by hand, and wrote it back with `mergeFields` — with a
 * comment explaining that a plain `merge: true` would deep-merge and silently
 * turn the move into an addition. None of that survives:
 *
 *   1. `DELETE … WHERE uid, post_id` — drop whatever code this prompt answers
 *      to now. A prompt has at most one, so an update is a move, not an
 *      addition. This is the whole of the old `Object.entries().filter()`.
 *   2. Count, and refuse at the cap. After the delete, so re-assigning a prompt
 *      that already had a code cannot trip the cap — same ordering as before.
 *   3. `INSERT`. If the extension already addresses a different prompt the
 *      primary key rejects it, and that rejection *is* the taken-check. We
 *      never read to find out.
 *
 * Step 3 collapses a read-then-check into a constraint, so the classic race —
 * two requests both reading "free" and both writing — cannot happen even in
 * principle. The old code could not have that race either, but only because
 * Firestore transactions retried on contention; here it is a property of the
 * table.
 *
 * Re-assigning a prompt to the extension it already holds is a no-op that
 * succeeds: step 1 removes the row and step 3 puts it back.
 */
export async function setPromptExtension(
    uid: string,
    postId: string,
    extension: string | null,
): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');

        await client.query('DELETE FROM voicemail_extensions WHERE uid = $1 AND post_id = $2', [
            uid,
            postId,
        ]);

        if (extension) {
            const { rows } = await client.query<{ count: number }>(
                'SELECT count(*)::int AS count FROM voicemail_extensions WHERE uid = $1',
                [uid],
            );
            if ((rows[0]?.count ?? 0) >= MAX_EXTENSIONS) {
                throw new TooManyExtensionsError();
            }

            try {
                await client.query(
                    'INSERT INTO voicemail_extensions (uid, extension, post_id) VALUES ($1, $2, $3)',
                    [uid, extension, postId],
                );
            } catch (err) {
                // The only constraint that can fire here is `(uid, extension)`:
                // `(uid, post_id)` was just cleared by the DELETE above, in this
                // same transaction.
                if (isUniqueViolation(err)) throw new ExtensionTakenError(extension);
                throw err;
            }
        }

        await client.query('COMMIT');
    } catch (err) {
        // Rolling back a transaction that already failed is harmless; not
        // rolling one back leaves the connection poisoned for whoever gets it
        // next out of the pool.
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}
