import { NextRequest } from 'next/server';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { atprotoMobileRedirectUri, getAtprotoOAuthClient } from '@/lib/atproto/client';
import {
    deepLinkRedirect,
    mintMobileSession,
    signInWithAtprotoDid,
    storeHandoffCode,
} from '@/lib/atproto/mobile-handoff';
import logger from '@vox-pop/bff-client/logger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/callback/mobile
 *
 * The OAuth callback for apps/mobile. Resolves the DID to a uid, mints the
 * opaque `vps_` session the app will carry, parks it in the BFF's one-time-code
 * store, and hands the app only the code over the `voxpop://auth/callback` deep
 * link.
 *
 * Identity phase 4 changed what is parked, not how: it was a Firebase custom
 * token, redeemed on-device with `signInWithCustomToken`. The app no longer runs
 * the Firebase client SDK, so the session is minted here instead.
 *
 * ## Why this is a separate route rather than a branch on the shared callback
 *
 * **Every exit from this handler is a deep link — that is the whole point.**
 * The shared callback can only discover it is serving mobile by decoding
 * `appState`, which is available only *after* `client.callback()` resolves. So
 * a throw from inside that call — an expired or already-consumed authorization
 * session, which is the most likely failure in practice — lands in a catch that
 * cannot distinguish mobile from web and redirects to an http(s) page.
 *
 * That strands the app. `WebBrowser.openAuthSessionAsync` resolves only on a
 * redirect to the registered deep link or on a manual dismiss, so the user sits
 * on a spinner behind an in-app browser showing a Vox Pop settings page, with
 * no indication anything failed. Dispatching on the request path instead means
 * the client is known before any parsing, and the failure returns control to
 * the app with a reason it can render.
 *
 * The deep-link target is a hardcoded constant in `mobile-handoff.ts`, never
 * read from `state` — see the note there.
 */
export async function GET(req: NextRequest) {
    const params = req.nextUrl.searchParams;

    // The PDS reports user-denied consent as an `error` param rather than a
    // code. Handle it before `client.callback()`, which would otherwise throw
    // and flatten a deliberate cancel into a generic failure.
    const pdsError = params.get('error');
    if (pdsError) {
        logger.info({ pdsError }, '[AT Proto] mobile callback: PDS returned an error');
        return deepLinkRedirect({ error: pdsError === 'access_denied' ? 'cancelled' : 'pds_error' });
    }

    try {
        // The dashboard origin explicitly, matching `authorize-login`'s mobile
        // branch: `atprotoMobileRedirectUri()` is registered there and nowhere
        // else, so resolving this from `Host` could only ever produce a client
        // whose metadata does not list the URI being exchanged.
        const client = getAtprotoOAuthClient(APP_CONFIG.BASE_URL);
        // `redirect_uri` must be passed here too, not just at authorize time.
        // The library does not persist the authorizing redirect URI in the state
        // store; at code exchange it falls back to `redirect_uris[0]` — the
        // browser one — and the PDS rejects the mismatch with `invalid_grant`.
        // Knowing the URI from the request path alone, with nothing decoded yet,
        // is exactly what this route being separate buys us.
        const { session, state } = await client.callback(params, {
            redirect_uri: atprotoMobileRedirectUri(),
        });

        if (!state) {
            logger.error('[AT Proto] mobile callback missing state');
            return deepLinkRedirect({ error: 'invalid_state' });
        }

        let decoded: { mode?: string; handle?: string; verifier?: string } | null = null;
        try {
            const payload = JSON.parse(Buffer.from(state, 'base64url').toString());
            if (payload && typeof payload === 'object') decoded = payload;
        } catch {
            // ignore — decoded stays null
        }

        if (!decoded?.verifier) {
            // Without the verifier there is nothing to bind the code to, so the
            // app could never redeem it. Fail here rather than store a code no
            // one can use.
            logger.error('[AT Proto] mobile callback: no verifier in state');
            return deepLinkRedirect({ error: 'missing_verifier' });
        }

        const result = await signInWithAtprotoDid(session.did, decoded.handle ?? '');
        if (!result.ok || !result.uid) {
            return deepLinkRedirect({ error: result.reason ?? 'signin_failed' });
        }

        const minted = await mintMobileSession(result.uid);
        if (!minted.ok) {
            return deepLinkRedirect({ error: minted.reason });
        }

        // The JWT pair is the whole credential set since collapse phase 3c —
        // the opaque `vps_` that used to be parked beside it is not minted any
        // more, because nothing on the device redeems it.
        const stored = await storeHandoffCode(
            {
                uid: result.uid,
                accessToken: minted.accessToken,
                accessExpiresAt: minted.accessExpiresAt,
                refreshToken: minted.refreshToken,
                refreshExpiresAt: minted.refreshExpiresAt,
            },
            decoded.verifier,
        );
        if (!stored.ok || !stored.code) {
            return deepLinkRedirect({ error: stored.reason ?? 'handoff_failed' });
        }

        logger.info({ did: session.did }, '[AT Proto] mobile login: handoff code stored, deep-linking');
        return deepLinkRedirect({ code: stored.code });
    } catch (err) {
        // Reached most often when `client.callback()` rejects an unknown or
        // expired authorization session — including a browser re-requesting
        // this URL after the state was already consumed. The reason is
        // deliberately coarse: it is rendered by the app and reaches an
        // unauthenticated caller, so it must not echo internals.
        logger.error({ err }, '[AT Proto] mobile callback failed');
        return deepLinkRedirect({ error: 'invalid_session' });
    }
}
