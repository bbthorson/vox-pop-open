import { getSql } from '../../../lib/neon.js';
import { parseRows, UidRowSchema } from '../../../lib/sql-rows.js';
import { sealPii } from '../../../lib/pii-crypto.js';
/**
 * A dev fixture identity.
 *
 * Declared here because this is now the only implementation. It lived in the
 * Firebase twin until that adapter was deleted, and was imported across — which
 * is how a type describing an app-level concept ended up owned by a storage
 * backend.
 */
export interface DevUserFixture {
    uid: string;
    handle?: string;
    displayName?: string;
    phoneNumber?: string;
    /** Synthetic AT Protocol DID — see the backfill note in `ensureDevUser`. */
    blueskyDid?: string;
}

/**
 * The emulator-only dev fixture write — the Postgres half of
 * `adapters/outbound/firebase/dev-fixtures.ts`.
 *
 * ## Why this file exists at all, rather than the caller using the bindings
 *
 * It is the second of the two files Phase 1 of this migration was written
 * about. `dev-fixtures.ts` and `org-membership-sync.ts` both reached past the
 * seam into the `users` and `handles` collections directly, which is exactly the
 * shape of the split-brain Wave 1 shipped in `reply-notifications.ts` — a
 * *consumer* touching a collection the adapter-by-adapter inventory had already
 * moved. Push stopped and the unread badge froze, silently, on the main reply
 * path (PR #894). `org-membership-sync.ts` is deleted by this wave;
 * this is what stops `dev-fixtures` from becoming the same bug.
 *
 * The obvious alternative — have `ensureDevUser` compose `ensureAuthUser` +
 * `ensureUserStub` + `claimHandle` through `lib/ports/bindings.ts` — does not
 * work, and the reason is worth recording so nobody tries it again. Those
 * primitives mean different things on either side of the switch: in Firebase,
 * `ensureAuthUser` creates an *Auth record* and `ensureUserStub` creates a
 * *document*, two stores and two answers to "did I create it"; in Postgres they
 * are the same row, so the second call always reports `false` and the fixture
 * would silently never get its handle. A store-agnostic composition of
 * store-specific primitives is a fiction. Two implementations behind one binding
 * is the honest version, and it is what every other adapter here does.
 *
 * ## Create-if-absent, never update
 *
 * With exactly one exception, `blueskyDid`, which is backfilled onto an
 * existing row when that row has none — see the note at the statement.
 *
 * The statement below writes only when the row is missing. That rule came with
 * this module from `apps/web`'s dev-login route (Drift #8) and exists for a
 * specific reason: `tier` and its provenance are owned by `scripts/seed-dev.ts`
 * and by `setUserTier`. A login shortcut that rewrote the user on every call
 * would silently reset a seeded `creator_pro` fixture back to a bare stub, and
 * the "pro" half of every gate test would stop reproducing — with nothing in the
 * diff to explain why.
 *
 * ## Omitting `handle` is a mode, not a smaller version of the same thing
 *
 * With a handle: a complete profile, plus the `handles` reservation. That is
 * dev-login's case — a fixture you can sign in as and browse.
 *
 * Without one: the **unonboarded** state, `handle = ''`. That is the state
 * production actually produces, because the sign-in path calls `ensureUserStub`
 * the moment it first sees a uid, and it is the one Playwright's
 * route-protection spec needs: `(dashboard)/layout` sends a profile with no
 * handle to `/onboard`.
 *
 * Note what it is *not*: an identity with no profile at all. That state bounces
 * to `/login` via `requireProfile`, and nothing in production creates it — in
 * Postgres nothing *can*, because the identity and the profile are one row.
 */
export async function ensureDevUser(fixture: DevUserFixture): Promise<{ created: boolean }> {
    const { uid, handle, displayName, phoneNumber, blueskyDid } = fixture;

    // `handle` falls back to '' — the unonboarded marker the dashboard layout
    // keys on — and never to NULL: the value has to be present for
    // `!profile.handle` to mean "not onboarded yet" rather than "written by
    // something that forgot the field".
    const phone = await sealPii('users.phone', uid, phoneNumber);
    const created = parseRows(UidRowSchema, await getSql()`
        INSERT INTO users (uid, handle, display_name, phone_hash, phone_ciphertext, bluesky_did)
        VALUES (${uid}, ${handle ?? ''}, ${displayName ?? null}, ${phone.hash}, ${phone.ciphertext},
                ${blueskyDid ?? null})
        ON CONFLICT (uid) DO NOTHING
        RETURNING uid
    `);

    // The one thing that is backfilled onto an existing row, and the exception
    // is narrow on purpose.
    //
    // dev-login's synthetic DID is what lets a dev session reach `/admin`, and
    // it has to live on the account because the BFF stopped accepting a
    // caller-supplied `did` at mint time. `npm run dev:stack` seeds these users
    // before apps/web ever starts, so create-only would mean the DID never
    // landed on the row that actually exists.
    //
    // `IS NULL` keeps the create-if-absent rule intact where it matters: a real
    // linked identity is never overwritten, and re-running the shortcut is a
    // no-op. Note this writes `bluesky_did` without `bluesky_handle` — the
    // profile view needs both to show a Bluesky link, so the fixture stays
    // visibly unlinked while `getLinkedDid` (which reads the column) answers.
    if (blueskyDid) {
        await getSql()`
            UPDATE users SET bluesky_did = ${blueskyDid}
            WHERE uid = ${uid} AND bluesky_did IS NULL
        `;
    }

    if (created.length === 0) return { created: false };

    // The reverse index, which the pre-move dev-login route did NOT write.
    // Without it `/@devtester` resolves to nothing, so a fixture created by the
    // login shortcut (rather than by the seed script) was reachable from the
    // dashboard and invisible from its own public page.
    //
    // `DO NOTHING` rather than the transactional claim `claimHandle` performs:
    // a dev fixture re-using a handle another fixture already holds is a seed
    // script to fix, not a 409 to raise at login time.
    if (handle) {
        await getSql()`
            INSERT INTO handles (handle, uid) VALUES (${handle}, ${uid})
            ON CONFLICT (handle) DO NOTHING
        `;
    }

    return { created: true };
}
