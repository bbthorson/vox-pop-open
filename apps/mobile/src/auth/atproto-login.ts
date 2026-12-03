import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { z } from 'zod';
import { AUTH_CALLBACK_URL, WEB_URL } from '@/config/app';
import { encodeVerifier, normalizeHandle, parseCallbackUrl } from './atproto-handoff';
import { saveSession } from './session-store';

/**
 * AT Protocol sign-in — the mobile app's primary auth path.
 *
 * **Web-brokered, not native.** The whole OAuth ceremony stays on apps/web,
 * because that is the origin the PDS validates against `client-metadata.json`
 * and the one its `redirect_uris` names. The device drives it through an in-app
 * browser and ends up holding the session JWT pair the BFF issued, which is what
 * every Vox Pop client authenticates with. Antiphony holds the PDS session
 * server-side, so a device-held atproto session would buy nothing.
 *
 * ```
 *   handle → POST /api/v1/atproto/authorize-login  → PDS consent
 *          → apps/web callback → one-time code over voxpop://auth/callback
 *          → POST /api/v1/atproto/exchange-code    → access + refresh token
 *          → session-store
 * ```
 *
 * The exchange is the end of the flow, with nothing left on the device to
 * redeem. Collapse phase 3c changed
 * what comes back — the JWT pair rather than the opaque `vps_` bearer — and
 * nothing else about the ceremony.
 *
 * **The verifier is the security of the last leg.** On Android any app can
 * register the `voxpop://` scheme and intercept the deep link. The verifier is
 * generated here, sent only over TLS to `authorize-login`, and never appears in
 * that link — so an interceptor holds the code but cannot spend it. Structurally
 * PKCE, applied to the handoff rather than the OAuth exchange.
 *
 * Errors carry which part of the stack failed, matching `dev-login.ts` — every
 * failure mode here is either a misconfigured origin or a PDS that didn't
 * recognise the handle, and those want very different fixes.
 */

const VERIFIER_BYTES = 32;

/**
 * Parsed rather than cast. Nothing type-checks the app against apps/web's route
 * handlers, so a rename on that side should surface as a clear parse failure
 * and not as a session saved with an `undefined` token.
 */
const isDevEnv = typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

const AuthorizeResponseSchema = z.object({
    data: z.object({
        url: z
            .string()
            .min(1)
            .refine(
                (u) => u.startsWith('https://') || (isDevEnv && u.startsWith('http://')),
                'Authorize URL must use https://',
            ),
    }),
});

const ExchangeResponseSchema = z.object({
    data: z.object({
        accessToken: z.string().min(1),
        accessExpiresAt: z.string().min(1),
        refreshToken: z.string().min(1),
        user: z.object({ uid: z.string().min(1) }),
    }),
});

/** Distinguishes "the user backed out" from "something broke". */
export type AtprotoLoginResult = { status: 'signed-in' } | { status: 'cancelled' };

/**
 * Thrown for every failure worth showing the user. `reason` is a stable code for
 * logging; `message` is the human-facing text.
 */
export class AtprotoLoginError extends Error {
    constructor(
        message: string,
        readonly reason: string,
    ) {
        super(message);
        this.name = 'AtprotoLoginError';
    }
}

function requireWebUrl(): string {
    if (!WEB_URL) {
        throw new AtprotoLoginError(
            'Sign-in is not configured: EXPO_PUBLIC_WEB_URL is unset. It must point at the apps/web origin — on a physical device, the machine\'s LAN IP rather than localhost.',
            'missing_web_url',
        );
    }
    return WEB_URL;
}

async function postJson(url: string, body: unknown): Promise<Response> {
    try {
        return await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    } catch {
        // The overwhelmingly likely cause, and the one that costs the most time
        // to diagnose from a bare "Network request failed".
        throw new AtprotoLoginError(
            `Could not reach apps/web at ${WEB_URL}. On a physical device EXPO_PUBLIC_WEB_URL must be the machine's LAN IP, not localhost.`,
            'transport',
        );
    }
}

/**
 * Run the full sign-in. Resolves `'cancelled'` if the user dismissed the
 * browser; throws `AtprotoLoginError` otherwise.
 */
export async function signInWithAtproto(rawHandle: string): Promise<AtprotoLoginResult> {
    const base = requireWebUrl();

    const handle = normalizeHandle(rawHandle);
    if (handle.length < 3) {
        throw new AtprotoLoginError('Enter your Bluesky handle, e.g. you.bsky.social', 'bad_handle');
    }

    const verifier = encodeVerifier(await Crypto.getRandomBytesAsync(VERIFIER_BYTES));

    // 1. Start the ceremony on apps/web, which owns the OAuth client.
    const authorizeRes = await postJson(`${base}/api/v1/atproto/authorize-login`, {
        handle,
        client: 'mobile',
        verifier,
    });
    if (!authorizeRes.ok) {
        // 502 is apps/web relaying a PDS/handle-resolution failure — by far the
        // most common real-world case, and the only one the user can fix.
        throw new AtprotoLoginError(
            authorizeRes.status === 502
                ? `Could not find the Bluesky account "${handle}". Check the handle and try again.`
                : `Sign-in could not be started (HTTP ${authorizeRes.status}).`,
            `authorize_${authorizeRes.status}`,
        );
    }

    const authorize = AuthorizeResponseSchema.safeParse(await authorizeRes.json().catch(() => null));
    if (!authorize.success) {
        throw new AtprotoLoginError('Sign-in returned an unexpected response.', 'authorize_shape');
    }

    // 2. Hand off to the browser for PDS consent. Resolves when the browser
    //    navigates to AUTH_CALLBACK_URL — which apps/web's callback redirects
    //    to, and app.json's intent filter claims.
    const browserResult = await WebBrowser.openAuthSessionAsync(
        authorize.data.data.url,
        AUTH_CALLBACK_URL,
    );

    if (browserResult.type !== 'success') {
        // 'cancel' (user dismissed) and 'dismiss' (programmatic) are both
        // ordinary outcomes, not failures — the caller shows nothing.
        return { status: 'cancelled' };
    }

    const callback = parseCallbackUrl(browserResult.url);
    if (callback.status === 'error') {
        throw new AtprotoLoginError('Bluesky sign-in did not complete.', callback.reason);
    }

    // 3. Redeem the one-time code. The verifier proves this is the same app
    //    that started the flow.
    const exchangeRes = await postJson(`${base}/api/v1/atproto/exchange-code`, {
        code: callback.code,
        verifier,
    });
    if (!exchangeRes.ok) {
        throw new AtprotoLoginError(
            'Sign-in expired before it completed. Please try again.',
            `exchange_${exchangeRes.status}`,
        );
    }

    const exchange = ExchangeResponseSchema.safeParse(await exchangeRes.json().catch(() => null));
    if (!exchange.success) {
        throw new AtprotoLoginError('Sign-in returned an unexpected response.', 'exchange_shape');
    }

    // 4. Persisting the session IS the sign-in. `saveSession` notifies
    //    `AuthProvider`, which is what moves the app off the login screen.
    const { accessToken, accessExpiresAt, refreshToken, user } = exchange.data.data;
    await saveSession({
        accessToken,
        accessExpiresAt,
        refreshToken,
        user: { uid: user.uid },
    });
    return { status: 'signed-in' };
}
