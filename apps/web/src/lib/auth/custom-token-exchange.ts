import logger from '@vox-pop/web-api/logger';

/**
 * Exchange a Firebase **custom token** for an **ID token**, server-side.
 *
 * ## Why this exists
 *
 * `createSessionCookie` takes an ID token, and the Admin SDK cannot mint one —
 * only the Identity Toolkit REST API can. Until now the only thing that could
 * perform that exchange was the Firebase **client** SDK, which is why the
 * AT Protocol login detoured through the browser at all: the callback minted a
 * custom token, parked it in a cookie, and `/complete-atproto-login` called
 * `signInWithCustomToken` purely so it could hand an ID token back to us.
 *
 * That round trip is the last thing forcing `firebase/auth` into apps/web's
 * browser bundle (identity phase 1). The REST endpoint the client SDK calls is
 * a plain HTTPS POST, so the server can make it directly and the browser never
 * needs a Firebase session.
 *
 * ## The API key
 *
 * **Not** `NEXT_PUBLIC_FIREBASE_API_KEY`. That key is HTTP-referrer-restricted
 * (it is handed to browsers), and a server-side call carries no referer, so
 * Identity Toolkit rejects it with 403 `API_KEY_HTTP_REFERRER_BLOCKED`. This
 * needs its own key, restricted by *API* to `identitytoolkit.googleapis.com`
 * and unrestricted by referrer — the split Google's own guidance describes for
 * browser vs. server keys.
 *
 * Against the Auth emulator no key is validated at all, which is why
 * `api/auth/dev-login/route.ts` has been doing this exchange happily with a
 * literal `fake-api-key` and never hit the restriction.
 */

const EXCHANGE_TIMEOUT_MS = 5_000;

export class CustomTokenExchangeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CustomTokenExchangeError';
    }
}

/**
 * Endpoint + key for the current environment. The emulator ignores the key, so
 * the placeholder there is deliberate and matches dev-login's existing call.
 */
function exchangeTarget(): { url: string; key: string } {
    // `FIREBASE_AUTH_EMULATOR_HOST` is set as a side effect of initializing the
    // Admin SDK (`lib/firebase/admin.ts`), which this module deliberately does
    // not import — so the flag is checked too, or a local login would be sent
    // to production Identity Toolkit with a placeholder key.
    const useEmulator =
        process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true' ||
        Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);

    if (useEmulator) {
        const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
        return {
            url: `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken`,
            key: 'fake-api-key',
        };
    }

    const key = process.env.FIREBASE_SERVER_API_KEY;
    if (!key) {
        throw new CustomTokenExchangeError(
            'FIREBASE_SERVER_API_KEY not configured — cannot exchange a custom token server-side. ' +
                'It must be an Identity-Toolkit-scoped key with NO HTTP referrer restriction; the ' +
                'public NEXT_PUBLIC_FIREBASE_API_KEY will 403 from a server.',
        );
    }

    return {
        url: 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken',
        key,
    };
}

/**
 * Returns the ID token for `customToken`.
 *
 * Throws rather than returning a result union: every caller is a login path
 * where failure means "redirect to /login with an error", and there is no
 * partial success worth modelling.
 */
export async function exchangeCustomTokenForIdToken(customToken: string): Promise<string> {
    const { url, key } = exchangeTarget();

    let res: Response;
    try {
        res = await fetch(`${url}?key=${encodeURIComponent(key)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: customToken, returnSecureToken: true }),
            signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
        });
    } catch (err) {
        logger.error({ err }, '[auth] custom-token exchange transport failed');
        throw new CustomTokenExchangeError('Identity Toolkit unreachable');
    }

    if (!res.ok) {
        // The body carries Google's own reason (INVALID_CUSTOM_TOKEN,
        // API_KEY_HTTP_REFERRER_BLOCKED, …). Logged, never surfaced to the user:
        // it can name the project and the key's restriction posture.
        const body = await res.text().catch(() => '');
        logger.error(
            { status: res.status, body },
            '[auth] custom-token exchange rejected by Identity Toolkit',
        );
        throw new CustomTokenExchangeError(`Identity Toolkit ${res.status}`);
    }

    const json = (await res.json().catch(() => null)) as { idToken?: unknown } | null;
    if (typeof json?.idToken !== 'string' || !json.idToken) {
        throw new CustomTokenExchangeError('Identity Toolkit returned no idToken');
    }

    return json.idToken;
}
