import { incrementUnreadReplyCount } from '../../../lib/ports/bindings.js';
import { pushToUser } from './push-to-user.js';

/**
 * Best-effort recipient notification for a newly-created reply (F3 Tier 1).
 * Called from the BFF's create-reply orchestration (`lib/reply-creation.ts`).
 *
 * Increments the recipient's unread-reply badge, which `users-actions.ts`'s
 * `POST /badges/read` resets — without this, that endpoint's counter would
 * always reset 0→0 — then pushes to every registered device through
 * `push-to-user.ts`, which also prunes the devices that are gone.
 *
 * Callers MUST treat this as best-effort: wrap in try/catch and never let a
 * notification failure block the reply-creation response.
 *
 * Store access goes through `lib/ports/bindings.ts` (Wave 1 shipped a silent
 * split-brain when this module read tokens and badges from a different store
 * than the one the routes wrote to).
 */

interface NotifyNewReplyOptions {
    /** Sender label for the notification title (handle, display name, or "Someone"). */
    authorLabel: string;
    /** URL the notification opens on click. */
    clickUrl: string;
    /** The reply's post id — included in the push payload for client routing. */
    postId: string;
    /**
     * Why this person hears about it. `recipient` (the default) is the person
     * the reply answers: it lands in their inbox, so it counts toward their
     * unread badge. `follower` follows the reply's org prompt
     * (`specs/organizations.md` § 3): the reply is not in their inbox, so the
     * badge is left alone, and the body says why they were told.
     */
    reason?: 'recipient' | 'follower';
}

export async function notifyNewReply(recipientUid: string, opts: NotifyNewReplyOptions): Promise<void> {
    const isFollower = opts.reason === 'follower';
    // The badge first, so it counts the reply even when no device is registered.
    const newUnreadCount = isFollower ? undefined : await incrementUnreadReplyCount(recipientUid);

    await pushToUser(recipientUid, {
        title: `New reply from ${opts.authorLabel}`,
        body: isFollower ? 'Reply to a prompt you follow' : 'Reply to your prompt',
        url: opts.clickUrl,
        data: { postId: opts.postId },
        postId: opts.postId,
        ...(newUnreadCount !== undefined ? { badge: newUnreadCount } : {}),
        logTag: 'reply-notifications',
    });
}
