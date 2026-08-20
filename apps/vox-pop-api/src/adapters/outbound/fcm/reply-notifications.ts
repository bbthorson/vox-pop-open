import { logger } from '../../../lib/logger.js';
import {
    disableFcmToken,
    incrementUnreadReplyCount,
    listFcmTokens,
} from '../../../lib/ports/bindings.js';
import { sendEach, type FcmMessage, type FcmSendResult } from './fcm-client.js';

/**
 * Best-effort recipient notification for a newly-created reply (F3 Tier 1).
 * Ported from `functions/src/triggers/replies.ts::onReplyCreated`, adapted to be
 * called synchronously from the BFF's create-reply orchestration
 * (`lib/reply-creation.ts`) instead of a Firestore trigger — replies live in
 * Antiphony's Firestore, not this project's, so the old
 * `onDocumentCreated('replies/{replyId}', ...)` trigger can no longer fire.
 *
 * Increments the recipient's unread-reply badge, which `users-actions.ts`'s
 * `POST /badges/read` resets — without this, that endpoint's counter would
 * always reset 0→0.
 *
 * Callers MUST treat this as best-effort: wrap in try/catch and never let a
 * notification failure block the reply-creation response.
 *
 * ## Why this is no longer a Firebase adapter
 *
 * It moved out of `adapters/outbound/firebase/` when the last `firebase-admin`
 * call left it. Its store access has gone through `lib/ports/bindings.ts` since
 * Wave 1 (which is where a real split-brain hid: badges and tokens were being
 * read from Firestore while the service ran on Postgres, silently); what
 * remained was `getAdminMessaging()`, and that is now
 * [`fcm-client.ts`](./fcm-client.ts) — an authenticated POST to FCM HTTP v1.
 *
 * **FCM itself stays** (`specs/future/cloudflare-migration.md` § 10). It is not
 * lock-in: native Android delivery goes through FCM regardless of who hosts the
 * backend, and Cloudflare's push support is Web Push/VAPID, which is browsers
 * only and cannot serve `apps/mobile`'s native token.
 */

interface NotifyNewReplyOptions {
    /** Sender label for the notification title (handle, display name, or "Someone"). */
    authorLabel: string;
    /** URL the notification opens on click. */
    clickUrl: string;
    /** The reply's post id — included in the FCM data payload for client routing. */
    postId: string;
}

/**
 * Codes that mean the token is dead and should be removed.
 *
 * `UNREGISTERED` is unambiguous: the app was uninstalled or the token was
 * rotated. It is safe to prune on sight.
 *
 * `INVALID_ARGUMENT` is **not**, and that is the trap this list exists to
 * document. FCM returns it both for a malformed registration token *and* for a
 * malformed message — and the second one fails every token in the batch
 * identically. Pruning on it unconditionally would mean a single bad payload
 * deletes every device a user owns, permanently, on a code path nobody is
 * watching because it is best-effort. So it is handled separately below rather
 * than listed here.
 */
const ALWAYS_STALE = new Set(['UNREGISTERED']);

export async function notifyNewReply(recipientUid: string, opts: NotifyNewReplyOptions): Promise<void> {
    // Both of these go through `lib/ports/bindings.ts` rather than a store
    // directly — see the module note above on why that matters here in
    // particular.
    const [newUnreadCount, tokens] = await Promise.all([
        incrementUnreadReplyCount(recipientUid),
        listFcmTokens(recipientUid),
    ]);

    if (tokens.length === 0) {
        logger.debug({ recipientUid }, '[reply-notifications] no FCM tokens registered; skipping push');
        return;
    }

    const message: FcmMessage = {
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
            // snake_case: this is the REST field name. See `FcmMessage`.
            fcm_options: { link: opts.clickUrl },
        },
        apns: {
            payload: {
                aps: { badge: newUnreadCount },
            },
        },
    };

    const results = await sendEach(tokens, message);
    if (results.every((r) => r.success)) return;

    const staleTokens = collectStaleTokens(recipientUid, tokens, results);

    // Sequential rather than parallel: this is best-effort cleanup on a path the
    // caller already treats as fire-and-forget, and a burst of deletes is not
    // worth the concurrency.
    for (const token of staleTokens) {
        await disableFcmToken(recipientUid, token);
    }
}

/**
 * Decide which tokens to delete, logging every failure either way.
 *
 * The `INVALID_ARGUMENT` rule: prune only when at least one *other* token
 * succeeded. A success in the same batch is proof the message itself is valid,
 * which is precisely what distinguishes "this token is malformed" from "this
 * payload is malformed". When nothing succeeded, that is a payload bug — the
 * tokens are innocent, so nothing is pruned and it is logged at `error` rather
 * than `warn`, because unlike a dead token it needs a human.
 */
function collectStaleTokens(
    recipientUid: string,
    tokens: string[],
    results: FcmSendResult[],
): string[] {
    const anySucceeded = results.some((r) => r.success);
    const stale: string[] = [];

    results.forEach((result, idx) => {
        if (result.success) return;
        const token = tokens[idx]!;
        const { errorCode, status, message } = result;

        if (ALWAYS_STALE.has(errorCode ?? '')) {
            stale.push(token);
        } else if (errorCode === 'INVALID_ARGUMENT' && anySucceeded) {
            stale.push(token);
        } else if (errorCode === 'INVALID_ARGUMENT') {
            logger.error(
                { recipientUid, status, errorCode, message },
                '[reply-notifications] every send failed with INVALID_ARGUMENT — treating this as a bad payload, not bad tokens; nothing pruned',
            );
            return;
        }

        logger.warn(
            { recipientUid, token, status, errorCode, message },
            '[reply-notifications] send failed',
        );
    });

    return stale;
}
