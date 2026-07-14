import { getAdminDb, getAdmin } from '../../../lib/firebase-admin.js';

/**
 * Vox Pop app-enrichment for prompts, keyed by post id — `prompt_app_state/
 * {postId}`. This is the doc `prompts.ts`'s create-prompt handler already
 * flagged as "the natural landing spot" for per-prompt app state; F2 ("read
 * composition") is the first consumer, needing exactly one field: how many
 * replies a prompt has received, since Antiphony's own `AudioPostView` has
 * no such counter (it's Vox Pop app policy, not protocol state).
 *
 * Deliberately NOT the `ReplyEnrichmentRecord` cluster (CRM notes, AI
 * transcript/sentiment, social video) — that's F4-scoped (re-keying by post
 * URI, still open) and keyed per-reply, not per-prompt. This module only
 * owns the per-prompt state a list/detail view needs.
 *
 * ## Why `status` lives here and not in Antiphony (Stream 4 F7 H)
 *
 * Archiving a prompt is **Vox Pop lifecycle policy, not a protocol fact**. In
 * atproto terms an archived post is still a perfectly valid, published record —
 * "archived" means *this app* stops surfacing it and stops taking new replies.
 * Pushing it upstream would mean either mutating the record (rewriting history
 * for a state that is none of the protocol's business) or inventing a
 * Vox-Pop-specific field in a lexicon other clients share. So it sits beside
 * `replyCount`, which is app policy for exactly the same reason.
 */

/** App-layer lifecycle. `archived` = hidden from the owner's default list and
 *  closed to new replies; the Antiphony post itself is untouched. */
export type PromptStatus = 'live' | 'archived';

export interface PromptAppState {
    replyCount: number;
    /** Converted to a plain `Date` at the read boundary — matches
     *  `FirestoreTimestampSchema`'s output type, so callers can hand this
     *  straight to a Zod-validated response without a raw Firestore
     *  `Timestamp` leaking into the API contract. */
    lastReplyAt?: Date;
    /** Absent doc / absent field both mean `live` — the doc is created lazily
     *  (on first reply, or on first archive), so "no state" is the norm. */
    status: PromptStatus;
}

function promptAppStateCollection() {
    return getAdminDb().collection('prompt_app_state');
}

/**
 * Batched lookup for a list view — one Firestore round trip via `getAll`
 * regardless of how many prompts are on the page (never hydrate in a loop).
 * Prompts with no replies yet (no doc) are simply absent from the returned
 * map; callers default to `{replyCount: 0}`.
 */
export async function getPromptAppStates(postIds: string[]): Promise<Map<string, PromptAppState>> {
    const result = new Map<string, PromptAppState>();
    if (postIds.length === 0) return result;

    const db = getAdminDb();
    // Dedupe before building refs — a caller-supplied list with repeats
    // (or, defensively, an upstream page with a duplicate) would otherwise
    // fetch the same doc more than once in one `getAll` round trip.
    const uniqueIds = Array.from(new Set(postIds));
    const refs = uniqueIds.map((id) => promptAppStateCollection().doc(id));
    const docs = await db.getAll(...refs);

    for (const doc of docs) {
        if (!doc.exists) continue;
        const data = doc.data() as
            | { replyCount?: number; lastReplyAt?: FirebaseFirestore.Timestamp; status?: string }
            | undefined;
        result.set(doc.id, {
            replyCount: data?.replyCount ?? 0,
            lastReplyAt: data?.lastReplyAt?.toDate(),
            // Anything other than the one non-default value reads as `live`. A
            // doc written by a future version with a status we don't know must
            // not make a prompt vanish from its owner's list.
            status: data?.status === 'archived' ? 'archived' : 'live',
        });
    }
    return result;
}

export async function getPromptAppState(postId: string): Promise<PromptAppState> {
    const states = await getPromptAppStates([postId]);
    return states.get(postId) ?? { replyCount: 0, status: 'live' };
}

/**
 * Archive or re-activate a prompt. `merge: true` because the doc may not exist
 * yet (a prompt with no replies has no app-state doc) and, when it does, it
 * carries the reply counter this write must not clobber.
 *
 * Ownership is the CALLER's job — see `checkPromptOwnership`. This layer takes
 * a post id and does what it's told.
 */
export async function setPromptStatus(postId: string, status: PromptStatus): Promise<void> {
    await promptAppStateCollection().doc(postId).set({ status }, { merge: true });
}

/**
 * Called best-effort from `reply-creation.ts` after a successful write —
 * increments the THREAD ROOT prompt's count regardless of reply depth (a
 * reply-to-a-reply still counts toward the original prompt's engagement,
 * matching the legacy `PromptView.replyCount` semantics). `set(..., {merge:
 * true})` so the first reply creates the doc — no eager creation at
 * create-prompt time.
 */
export async function incrementPromptReplyCount(rootPostId: string): Promise<void> {
    const admin = getAdmin();
    await promptAppStateCollection()
        .doc(rootPostId)
        .set(
            {
                replyCount: admin.firestore.FieldValue.increment(1),
                lastReplyAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true },
        );
}
