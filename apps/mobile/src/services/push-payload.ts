import { z } from 'zod';

/**
 * Push payload shapes — the pure half of `push.ts`.
 *
 * Split for the same reason as the `*-wire.ts` modules: `push.ts` imports
 * `expo-notifications` and `apiClient`, and vitest has no React Native
 * transform (see vitest.config.ts). The routing decision — which screen a tap
 * opens — is the part worth asserting on, so it lives here.
 *
 * **What the server actually sends.** `notifyNewReply` in the BFF
 * (`adapters/outbound/firebase/reply-notifications.ts`) builds one FCM message
 * per new reply:
 *
 * ```
 * notification: { title: 'New reply from …', body: 'Reply to your prompt' }
 * data:         { url: '<baseUrl>/dashboard', postId: '<reply post id>' }
 * ```
 *
 * `postId` is the only routable thing in there. `url` is the WEB dashboard's
 * root — it is what the browser's service worker opens, and it names no reply
 * at all — so a mobile client that followed it would land the user on the tab
 * they were already on. Hence the order in {@link replyIdFromPushData}:
 * `postId` first, `url` only as a fallback for the day that field starts
 * carrying a per-reply path.
 */

/**
 * FCM data values are strings on the wire — Android's `RemoteMessage.data` is
 * `Record<string, string>` and iOS's `userInfo` is JSON-decoded, so anything
 * that is not a string here is a payload we did not send.
 *
 * Unknown keys pass through: the notification data is the server's to grow, and
 * a strict object would reject a message carrying a field this build has never
 * heard of — dropping a routable `postId` along with it.
 */
const PushDataSchema = z
    .object({
        postId: z.string().optional(),
        url: z.string().optional(),
    })
    .passthrough();

/** `…/replies/<id>` anywhere in a URL, stopping at a path, query or fragment boundary. */
const REPLY_PATH_PATTERN = /\/replies\/([^/?#]+)/;

/**
 * The reply id a push refers to, or `null` if it names none.
 *
 * Takes several candidate payloads because a notification carries its data in
 * more than one place: `request.content.data` is expo-notifications' normalized
 * copy, and `request.trigger.remoteMessage.data` is the raw Firebase message
 * (populated on Android). They usually agree; when the app is opened from the
 * system tray rather than from a foreground presentation, one of them can be
 * empty. Candidates are tried in order and the first with a usable id wins.
 *
 * Non-object candidates (`undefined`, a string, `null`) are skipped rather than
 * throwing — this runs on a tap, where the only wrong answer is a crash.
 */
export function replyIdFromPushData(...candidates: unknown[]): string | null {
    for (const candidate of candidates) {
        const parsed = PushDataSchema.safeParse(candidate);
        if (!parsed.success) continue;

        const postId = parsed.data.postId?.trim();
        if (postId) return postId;

        // Fallback only — see the note at the top of the file about what `url`
        // currently holds. Kept because it costs one regex and means a server
        // that starts sending a deep path routes correctly without an app release.
        const fromUrl = parsed.data.url?.match(REPLY_PATH_PATTERN)?.[1]?.trim();
        if (fromUrl) return decodeURIComponent(fromUrl);
    }

    return null;
}

/**
 * The in-app route a push should open, or `null` to leave navigation alone.
 *
 * `/replies/{id}` is `app/replies/[id].tsx`, which renders from the local
 * `inbox_cache` — so a tap opens instantly and works offline for anything the
 * feed has already listed. A voicemail that arrived while the app was killed is
 * not in that cache yet, which is why the tap handler invalidates the feed
 * alongside navigating (see `use-push-notifications.ts`).
 */
export function replyHrefFromPushData(...candidates: unknown[]): string | null {
    const replyId = replyIdFromPushData(...candidates);
    return replyId ? `/replies/${encodeURIComponent(replyId)}` : null;
}
