import admin from 'firebase-admin';
import { getAdminMessaging } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';
import {
    disableFcmToken,
    incrementUnreadReplyCount,
    listFcmTokens,
} from '../../../lib/ports/bindings.js';

/**
 * Best-effort recipient notification for a newly-created reply (F3 Tier 1).
 * Ported from `functions/src/triggers/replies.ts::onReplyCreated`, adapted
 * to be called synchronously from the BFF's create-reply orchestration
 * (`lib/reply-creation.ts`) instead of a Firestore trigger — replies now live
 * in Antiphony's own Firestore, not this project's, so the old
 * `onDocumentCreated('replies/{replyId}', ...)` trigger can no longer fire.
 *
 * Increments the recipient's unread-reply badge, which `users-actions.ts`'s
 * `POST /badges/read` resets — without this, that endpoint's counter would
 * always reset 0→0.
 *
 * Callers MUST treat this as best-effort: wrap in try/catch and never let a
 * notification failure block the reply-creation response.
 *
 * ## This file no longer touches Firestore
 *
 * It used to, in three places — the badge increment, the token read, and the
 * stale-token prune — all of them collections Wave 1 had already moved to
 * Postgres. That made it the migration's one live split-brain: with
 * `DATABASE_URL` bound, badges never rose and push never fired, silently, on
 * the main reply path. All three now go through `lib/ports/bindings.ts`.
 *
 * **It still imports `firebase-admin` for `getAdminMessaging`**, which is FCM,
 * not Firestore — a different Google product that
 * `specs/future/cloudflare-migration.md` § 10 deliberately keeps (native
 * Android delivery goes through FCM regardless of who hosts the backend).
 * Swapping the SDK for an authenticated `fetch` to FCM HTTP v1 is a contained
 * later change; when it lands this file stops being a Firebase adapter at all
 * and should move out of this directory.
 */

interface NotifyNewReplyOptions {
    /** Sender label for the notification title (handle, display name, or "Someone"). */
    authorLabel: string;
    /** URL the notification opens on click. */
    clickUrl: string;
    /** The reply's post id — included in the FCM data payload for client routing. */
    postId: string;
}

export async function notifyNewReply(recipientUid: string, opts: NotifyNewReplyOptions): Promise<void> {
    // Both of these go through `lib/ports/bindings.ts` rather than Firestore.
    // They used to read and write this project's Firestore directly, which
    // meant that with `DATABASE_URL` bound the badge incremented in a document
    // nothing read and the token list came back empty — see the binding docs
    // for both. Neither failure raised anything.
    const [newUnreadCount, tokens] = await Promise.all([
        incrementUnreadReplyCount(recipientUid),
        listFcmTokens(recipientUid),
    ]);

    if (tokens.length === 0) {
        logger.debug({ recipientUid }, '[reply-notifications] no FCM tokens registered; skipping push');
        return;
    }

    const fcmMessage: admin.messaging.MulticastMessage = {
        notification: {
            title: `New reply from ${opts.authorLabel}`,
            body: 'Reply to your prompt',
        },
        data: {
            url: opts.clickUrl,
            postId: opts.postId,
        },
        webpush: {
            notification: { icon: '/icons/icon-192x192.png' },
            fcmOptions: { link: opts.clickUrl },
        },
        apns: {
            payload: {
                aps: { badge: newUnreadCount },
            },
        },
        tokens,
    };

    const response = await getAdminMessaging().sendEachForMulticast(fcmMessage);
    if (response.failureCount === 0) return;

    const staleTokens: string[] = [];
    response.responses.forEach((resp: admin.messaging.SendResponse, idx: number) => {
        if (resp.success) return;
        const code = resp.error?.code;
        logger.warn({ recipientUid, token: tokens[idx], err: resp.error }, '[reply-notifications] send failed');
        if (code === 'messaging/invalid-registration-token' || code === 'messaging/registration-token-not-registered') {
            staleTokens.push(tokens[idx]!);
        }
    });

    // Third store touch that used to go straight to Firestore. `disableFcmToken`
    // is the same call the notifications route makes, so pruning a dead token
    // here and the user turning notifications off there now land in one place.
    // Sequential rather than parallel: this is best-effort cleanup on a path
    // the caller already treats as fire-and-forget, and a burst of deletes is
    // not worth the concurrency.
    for (const token of staleTokens) {
        await disableFcmToken(recipientUid, token);
    }
}
