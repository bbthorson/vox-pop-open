import { getLinkedDid } from '../adapters/outbound/firebase/user-profile-read.js';
import { logger } from './logger.js';

/**
 * Resolve the identity the BFF asserts to Antiphony for a post-creating call.
 *
 * ## The rule
 *
 * Antiphony's service-auth contract (`specs/service-auth.md` in
 * `bbthorson/antiphony`) defines two actor headers, and they are not
 * interchangeable:
 *
 *   - `X-Antiphony-Acting-Actor` — the app's stable id for the end user.
 *     "Becomes `authorId` on created posts **and** the viewer for reply gating
 *     / `viewer` state." So it is overloaded: an identity assertion on writes,
 *     and a viewer / author-filter key on reads.
 *   - `X-Antiphony-Acting-Actor-Did` — optional. "Stamped as `authorDid` on
 *     created posts."
 *
 * Because the acting actor doubles as the read-side filter key, it is a **join
 * key**: posts are indexed under whatever the write path asserted, and the
 * read paths query by that same value. It therefore stays the Firebase uid,
 * unchanged. The DID rides *alongside* it as an attribute of authorship — it
 * is not a replacement.
 *
 * ## Why only post creation calls this
 *
 * `authorDid` is stamped on created posts and nowhere else, so this belongs on
 * the two `POST /api/v1/posts` sites (`prompts.ts` create-prompt,
 * `reply-creation.ts` create-reply) and nowhere else:
 *
 *   - **Reads** (~15 sites) pass a viewer or an author scope, not an authorship
 *     claim. A DID there means nothing.
 *   - **Blob upload** (`POST /api/v1/audio/upload`) returns a blob ref and
 *     creates no post, so there is nothing to stamp. Adding it would buy a
 *     Firestore read on the 25MB upload path in exchange for a header the
 *     platform drops.
 *
 * ## Coverage is partial, by design
 *
 * A null DID is the normal case for most callers, not a failure: repliers
 * authenticate by phone OTP and voicemail callers get a uid minted from their
 * number (`ensureUserForPhone`), and `specs/auth-architecture.md` is explicit
 * that repliers are "never required to hold an AT Protocol account". The header
 * is simply omitted for them — identical to the pre-existing behaviour.
 */
export interface ActingIdentity {
    /** The app's stable actor id (Firebase uid). Always present. */
    actingActor: string;
    /** The actor's linked AT Proto DID, when they have completed the OAuth ceremony. */
    actingActorDid?: string;
}

/**
 * Build the acting identity for `uid`. Costs one Firestore read; call it only
 * on paths that create a post (see the module doc).
 *
 * A read failure is **not** propagated. Authorship attribution is strictly
 * additive here — losing the DID degrades a new post to exactly the record we
 * would have written yesterday, whereas throwing would fail a create that is
 * otherwise perfectly valid. Callers get `{ actingActor }` and the post lands.
 *
 * It is logged at `warn` rather than swallowed silently, though: a null DID is
 * indistinguishable from the (common, correct) no-linked-identity case at the
 * call site, so an outage that quietly stripped `authorDid` off every post
 * would otherwise leave no trace anywhere.
 */
export async function actingIdentity(uid: string): Promise<ActingIdentity> {
    let did: string | null = null;
    try {
        did = await getLinkedDid(uid);
    } catch (err) {
        logger.warn(
            { err, uid },
            '[acting-identity] linked-DID read failed; creating post without authorDid',
        );
    }
    return did ? { actingActor: uid, actingActorDid: did } : { actingActor: uid };
}
