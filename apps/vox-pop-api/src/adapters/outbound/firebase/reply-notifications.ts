import admin from 'firebase-admin';
import { getAdminDb, getAdmin, getAdminMessaging } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';

/**
 * Best-effort recipient notification for a newly-created reply (F3 Tier 1).
 * Ported from `functions/src/triggers/replies.ts::onReplyCreated`, adapted
 * to be called synchronously from the BFF's create-reply orchestration
 * (`lib/reply-creation.ts`) instead of a Firestore trigger — replies now live
 * in Antiphony's own Firestore, not this project's, so the old
 * `onDocumentCreated('replies/{replyId}', ...)` trigger can no longer fire.
 *
 * Increments `users/{uid}.unreadReplyCount`, which `users-actions.ts`'s
 * `POST /badges/read` already reads/resets — without this, that endpoint's
 * counter would always reset 0→0.
 *
 * Callers MUST treat this as best-effort: wrap in try/catch and never let a
 * notification failure block the reply-creation response.
 */

interface NotifyNewReplyOptions {
    /** Sender label for the notification title (handle, display name, or "Someone"). */
    authorLabel: string;
    /** URL the notification opens on click. */
    clickUrl: string;
    /** The reply's post id — included in the FCM data payload for client routing. */
    postId: string;
}

function fcmDocRef(uid: string) {
    return getAdminDb().collection('users').doc(uid).collection('private_data').doc('fcm');
}

export async function notifyNewReply(recipientUid: string, opts: NotifyNewReplyOptions): Promise<void> {
    const db = getAdminDb();
    const admin_ = getAdmin();
    const recipientRef = db.collection('users').doc(recipientUid);

    const [recipientDoc, fcmDoc] = await Promise.all([recipientRef.get(), fcmDocRef(recipientUid).get()]);
    if (!recipientDoc.exists) {
        logger.debug({ recipientUid }, '[reply-notifications] recipient user document not found; skipping');
        return;
    }

    const currentUnreadCount = (recipientDoc.data()?.unreadReplyCount as number | undefined) ?? 0;
    const newUnreadCount = currentUnreadCount + 1;

    // `lastSeenAt` tracks the recipient's OWN activity (bumped by users-actions.ts's
    // `/badges/read`, when they actually open the app) — receiving a reply from
    // someone else is not activity, so it must not be touched here.
    await recipientRef.update({
        unreadReplyCount: admin_.firestore.FieldValue.increment(1),
    });

    const fcmTokens = fcmDoc.data()?.tokens;
    const tokens: string[] = fcmDoc.exists && Array.isArray(fcmTokens) ? (fcmTokens as string[]) : [];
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

    if (staleTokens.length > 0) {
        await fcmDocRef(recipientUid).update({
            tokens: admin_.firestore.FieldValue.arrayRemove(...staleTokens),
        });
    }
}
