import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { resolveBase } from '@vox-pop/bff-client/client';
import { completeAtprotoSignIn } from '@vox-pop/web-auth/lib/auth/http-otp-adapter';

/**
 * AT Protocol sign-in for repliers, the capture surface's half.
 *
 * A replier can prove who they are with their AT Protocol account instead of an
 * SMS code (`specs/organizations.md` § 5, "Reply spaces"). The ceremony runs on
 * apps/web, whose OAuth client PDSes know (`apps/web/src/lib/atproto/
 * responder-handoff.ts` has the whole flow); this side:
 *
 *  1. stages the recording, because the page is about to be left
 *     (`stageRecording`, the same `upload-pending` the embed uses);
 *  2. keeps a fresh verifier in `sessionStorage` and form-POSTs to apps/web
 *     (`startAtprotoSignIn`);
 *  3. on the way back, reads `#atproto_code=` from the fragment and redeems it
 *     with that verifier for a responder session (`takeAtprotoReturn`,
 *     `finishAtprotoSignIn`).
 *
 * The reply is still kept by the prompt's authority. The replier's DID goes on
 * it as `authorDid`; nothing is written to their own repo.
 */

const VERIFIER_KEY = 'voxpop_atproto_responder_verifier';

/** apps/web's route that starts the ceremony. */
function authorizeResponderUrl(): string {
    return `${APP_CONFIG.INBOX_BASE_URL}/api/v1/atproto/authorize-responder`;
}

/** 32 random bytes, base64url: the same size as the mobile handoff's verifier. */
function newVerifier(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

/**
 * Stage a recording at the BFF before leaving the page, and answer its
 * `pendingId`. The return URL carries it as `?pending=`, and the page's
 * existing pending-upload flow submits the reply once the replier is back and
 * signed in.
 */
export async function stageRecording(blob: Blob, promptId: string): Promise<string> {
    const formData = new FormData();
    formData.append('file', blob, 'reply.webm');
    formData.append('promptId', promptId);
    const res = await fetch(`${resolveBase()}/audio/upload-pending`, { method: 'POST', body: formData });
    const body = (await res.json().catch(() => ({}))) as {
        data?: { pendingId?: string };
        error?: { message?: string };
    };
    if (!res.ok || !body.data?.pendingId) {
        throw new Error(body.error?.message || `Couldn't save your recording (${res.status}).`);
    }
    return body.data.pendingId;
}

/**
 * Leave for the replier's PDS. A form POST, not `fetch`: it is a top-level
 * navigation (no CORS) and the verifier stays out of every URL.
 *
 * `returnTo` is this page's path, `/@creator/{promptId}` plus an optional
 * `?pending=`. apps/web accepts nothing else, and always sends the replier back
 * to the capture surface's origin.
 */
export function startAtprotoSignIn(handle: string, returnTo: string): void {
    const verifier = newVerifier();
    sessionStorage.setItem(VERIFIER_KEY, verifier);

    const form = document.createElement('form');
    form.method = 'POST';
    form.action = authorizeResponderUrl();
    for (const [name, value] of Object.entries({ handle: handle.replace(/^@/, '').trim(), verifier, returnTo })) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
}

type AtprotoReturn = { code: string } | { error: string };

/**
 * Read, and strip, the result apps/web put in the fragment. `null` when this
 * page load is not a return from AT Protocol sign-in. Stripped first, so a
 * reload never replays a code.
 */
export function takeAtprotoReturn(): AtprotoReturn | null {
    if (typeof window === 'undefined' || !window.location.hash) return null;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const code = params.get('atproto_code');
    const error = params.get('atproto_error');
    if (!code && !error) return null;

    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(null, '', url.toString());

    return code ? { code } : { error: error ?? 'signin_failed' };
}

/**
 * Redeem the code with the verifier this browser kept. The verifier is used
 * once and dropped whatever the outcome.
 */
export async function finishAtprotoSignIn(code: string): Promise<{ ok: true } | { ok: false; message: string }> {
    let verifier: string | null = null;
    try {
        verifier = sessionStorage.getItem(VERIFIER_KEY);
        sessionStorage.removeItem(VERIFIER_KEY);
    } catch {
        // Storage blocked: there is no verifier to present.
    }
    if (!verifier) return { ok: false, message: describeAtprotoError('missing_verifier') };

    const result = await completeAtprotoSignIn(code, verifier);
    if (result.ok) return { ok: true };
    if (result.error.code === 'account-unavailable') {
        return {
            ok: false,
            message: describeAtprotoError(
                result.error.reason === 'deactivated' ? 'account_deactivated' : 'account_disabled',
            ),
        };
    }
    return { ok: false, message: describeAtprotoError('signin_failed') };
}

/** What the replier is told for each `#atproto_error=` reason. */
export function describeAtprotoError(reason: string): string {
    switch (reason) {
        case 'handle_not_found':
            return "We couldn't find that account. Check the handle, e.g. you.bsky.social.";
        case 'rate_limited':
            return 'Too many sign-in attempts. Wait a minute and try again.';
        case 'callback_failed':
            return 'Sign-in was cancelled or didn’t finish. Try again, or use a text code.';
        case 'missing_verifier':
            return 'Sign-in has to finish in the same browser tab it started in. Try again.';
        case 'account_disabled':
            return 'This account has been disabled. Contact support if you think this is a mistake.';
        case 'account_deactivated':
            return 'This account was deactivated. Contact support if you want it restored.';
        default:
            return 'Signing in with AT Protocol didn’t work. Try again, or use a text code.';
    }
}

/** apps/web's route that starts the `link-responder` ceremony. */
function authorizeResponderLinkUrl(): string {
    return `${APP_CONFIG.INBOX_BASE_URL}/api/v1/atproto/authorize-responder-link`;
}

/**
 * Leave for the replier's PDS to link their AT Protocol account onto their
 * existing phone-verified Vox Pop account.
 */
export function startAtprotoLink(handle: string, ticket: string, returnTo: string): void {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = authorizeResponderLinkUrl();
    for (const [name, value] of Object.entries({
        handle: handle.replace(/^@/, '').trim(),
        ticket,
        returnTo,
    })) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
}

export type AtprotoLinkReturn = { linked: string } | { error: string };

/**
 * Read and strip `#atproto_linked=` or `#atproto_link_error=` from the URL fragment.
 */
export function takeAtprotoLinkReturn(): AtprotoLinkReturn | null {
    if (typeof window === 'undefined' || !window.location.hash) return null;
    const params = new URLSearchParams(window.location.hash.slice(1));
    const linked = params.get('atproto_linked');
    const error = params.get('atproto_link_error');
    if (!linked && !error) return null;

    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(null, '', url.toString());

    return linked ? { linked } : { error: error ?? 'link_failed' };
}

/** User-facing message for each `#atproto_link_error=` reason. */
export function describeAtprotoLinkError(reason: string): string {
    switch (reason) {
        case 'already_in_use':
            return 'That AT Protocol account is already linked to another Vox Pop account.';
        case 'session_expired':
            return 'Your session expired. Reply again to link your account.';
        case 'handle_not_found':
            return "We couldn't find that account. Check the handle, e.g. you.bsky.social.";
        case 'rate_limited':
            return 'Too many attempts. Wait a minute and try again.';
        case 'access_denied':
        case 'callback_failed':
            return 'Linking was cancelled or didn’t finish.';
        default:
            return 'Could not link your AT Protocol account right now. Please try again later.';
    }
}
