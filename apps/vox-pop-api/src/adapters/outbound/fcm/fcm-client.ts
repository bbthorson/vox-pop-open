import { getGoogleAccessToken, readServiceAccount } from '../../../lib/google-access-token.js';

/**
 * FCM HTTP v1 transport.
 *
 * Replaces `firebase-admin`'s `getMessaging()`, which cannot run on workerd.
 * The Admin SDK was doing three things here — minting a bearer token, POSTing
 * JSON, and normalizing the error shape. The first is
 * `lib/google-access-token.ts`; the other two are this file.
 *
 * ## One request per token, because v1 has no multicast
 *
 * `sendEachForMulticast` was an SDK convenience, not an API: it fanned out
 * client-side over the single-message endpoint and collated the results. The
 * legacy `batch` endpoint that once backed it is retired. So callers get
 * `sendEach`, which fans out the same way and returns results **positionally**,
 * matching the token array it was handed — that positional guarantee is what
 * lets a caller map a failure back to the token that caused it.
 *
 * ## Why the error mapping is narrow
 *
 * The only decision anyone makes from an FCM failure is whether to delete the
 * token, and deleting a live token means that device stops getting push with
 * nothing to indicate why. So this returns FCM's own `errorCode` verbatim and
 * takes no view: `reply-notifications.ts` decides, and its rule is documented
 * there.
 */

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/**
 * FCM HTTP v1 message. Deliberately snake_case where the REST API is:
 * `fcm_options`, not the Admin SDK's `fcmOptions`. The SDK translated between
 * the two, and sending the camelCase spelling to the REST endpoint is not an
 * error — the field is simply ignored, so notification click-through would stop
 * working silently. Typed here so the compiler catches the slip.
 */
export interface FcmMessage {
    notification?: { title?: string; body?: string };
    data?: Record<string, string>;
    webpush?: {
        notification?: Record<string, unknown>;
        fcm_options?: { link?: string };
    };
    apns?: { payload?: { aps?: Record<string, unknown> } };
}

export type FcmSendResult =
    | { success: true }
    | {
          success: false;
          /** FCM's own code, e.g. `UNREGISTERED`, `INVALID_ARGUMENT`. Null if unparseable. */
          errorCode: string | null;
          status: number;
          message: string;
      };

/**
 * Send one message to each token. Results are positional — `results[i]` is the
 * outcome for `tokens[i]`.
 *
 * Sends run in parallel: a user's device count is small and bounded, and the
 * caller is already on a best-effort path where latency matters more than
 * pacing. A rejected `fetch` (network, DNS) is folded into the same result
 * shape rather than thrown, so one dead socket cannot lose the other devices'
 * outcomes.
 */
export async function sendEach(tokens: string[], message: FcmMessage): Promise<FcmSendResult[]> {
    if (tokens.length === 0) return [];

    const { project_id: projectId } = readServiceAccount();
    const accessToken = await getGoogleAccessToken(FCM_SCOPE);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

    return Promise.all(
        tokens.map(async (token): Promise<FcmSendResult> => {
            try {
                const response = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        authorization: `Bearer ${accessToken}`,
                        'content-type': 'application/json',
                    },
                    body: JSON.stringify({ message: { ...message, token } }),
                });

                if (response.ok) return { success: true };

                const body = await response.text();
                return {
                    success: false,
                    errorCode: extractErrorCode(body),
                    status: response.status,
                    message: body,
                };
            } catch (err) {
                return {
                    success: false,
                    errorCode: null,
                    status: 0,
                    message: err instanceof Error ? err.message : String(err),
                };
            }
        }),
    );
}

/**
 * Pull FCM's specific `errorCode` out of a Google API error envelope.
 *
 * The useful code is NOT `error.status` — that is the generic gRPC status
 * (`NOT_FOUND`, `INVALID_ARGUMENT`), shared by every Google API. The FCM-specific
 * one lives in `error.details[]` under the `FcmError` type, and it is the field
 * that distinguishes "this token is dead" (`UNREGISTERED`) from "this project
 * is misconfigured" (`SENDER_ID_MISMATCH`) — two failures that both surface as
 * a 404. Falls back to `error.status` so an unrecognized envelope still yields
 * something loggable rather than null.
 */
function extractErrorCode(body: string): string | null {
    try {
        const parsed = JSON.parse(body) as {
            error?: {
                status?: string;
                details?: Array<{ '@type'?: string; errorCode?: string }>;
            };
        };
        const detail = parsed.error?.details?.find((d) => typeof d.errorCode === 'string');
        return detail?.errorCode ?? parsed.error?.status ?? null;
    } catch {
        return null;
    }
}
