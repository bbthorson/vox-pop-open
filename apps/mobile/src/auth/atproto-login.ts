import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { z } from 'zod';
import { AUTH_CALLBACK_URL, WEB_URL } from '@/config/app';
import {
    callbackErrorMessage,
    encodeVerifier,
    normalizeHandle,
    parseCallbackUrl,
    type HandleSuggestion,
} from './atproto-handoff';
import { peekSession, saveSession } from './session-store';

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
 * **Why the verifier is persisted and completion is single-flighted:**
 * On Android, `WebBrowser.openAuthSessionAsync` is a JS polyfill that races
 * `AppState` `'active'` (`{ type: 'dismiss' }`) against `Linking`'s `'url'`
 * event. When Chrome Custom Tabs redirects back to `voxpop://auth/callback`,
 * `MainActivity.onResume` often fires `'active'` first, causing
 * `openAuthSessionAsync` to resolve `'dismiss'` and drop the URL — while
 * `expo-router` navigates directly to `app/auth/callback.tsx` with the query
 * params. Persisting the verifier to AsyncStorage and sharing one in-flight
 * exchange promise lets whichever path receives the callback complete sign-in
 * cleanly (and survives an Android process restart mid-OAuth).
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
const PENDING_VERIFIER_KEY = '@voxpop/pending-atproto-verifier';

const LAST_ACCOUNT_KEY = '@voxpop/last-atproto-account';

let pendingVerifier: string | null = null;
/**
 * The exchange in progress, and the callback it is for. Keyed, because the two
 * paths that complete a sign-in can see different params: a call for one
 * callback must never be handed the outcome of another (an earlier failure
 * included, which is what used to turn a good code into "did not complete").
 */
let inFlightExchange: { key: string; promise: Promise<AtprotoLoginResult> } | null = null;
/**
 * Who the pending sign-in was started for, remembered on success. In memory
 * only: losing it to an Android process restart costs the one-tap row, nothing
 * more.
 */
let pendingAccount: LastAccount | null = null;

async function storePendingVerifier(verifier: string): Promise<void> {
    pendingVerifier = verifier;
    try {
        await AsyncStorage.setItem(PENDING_VERIFIER_KEY, verifier);
    } catch {
        // In-memory copy still covers the common same-process flow.
    }
}

async function loadPendingVerifier(): Promise<string | null> {
    if (pendingVerifier) return pendingVerifier;
    try {
        const stored = await AsyncStorage.getItem(PENDING_VERIFIER_KEY);
        if (stored) pendingVerifier = stored;
        return stored;
    } catch {
        return null;
    }
}

async function clearPendingVerifier(): Promise<void> {
    pendingVerifier = null;
    try {
        await AsyncStorage.removeItem(PENDING_VERIFIER_KEY);
    } catch {
        // Best-effort cleanup.
    }
}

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
class AtprotoLoginError extends Error {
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
 * Complete an in-flight AT-Proto sign-in from the `voxpop://auth/callback`
 * parameters (`code` or `error`).
 *
 * Single-flighted so if both `WebBrowser.openAuthSessionAsync` and
 * `app/auth/callback.tsx` receive the same redirect, only one request redeems
 * the one-time code.
 */
export function completeAtprotoCallback(params: {
    code?: string;
    error?: string;
}): Promise<AtprotoLoginResult> {
    const key = params.code ? `code:${params.code}` : `error:${params.error ?? ''}`;
    if (inFlightExchange?.key === key) return inFlightExchange.promise;
    // An error that lands while a code is being redeemed is a second answer to
    // one sign-in (the callback was requested twice), not a verdict on it: the
    // redemption decides.
    if (params.error && inFlightExchange?.key.startsWith('code:')) return inFlightExchange.promise;

    const run = (async (): Promise<AtprotoLoginResult> => {
        if (params.error) {
            // Same reasoning, after the fact: the sign-in already completed.
            if (peekSession()) return { status: 'signed-in' };
            await clearPendingVerifier();
            if (params.error === 'cancelled') {
                return { status: 'cancelled' };
            }
            throw new AtprotoLoginError(callbackErrorMessage(params.error), params.error);
        }

        if (!params.code) {
            // If `openAuthSessionAsync` already redeemed the code and saved the
            // session before this route mounted, treat it as signed in.
            if (peekSession()) return { status: 'signed-in' };
            throw new AtprotoLoginError(callbackErrorMessage('missing_code'), 'missing_code');
        }

        const verifier = await loadPendingVerifier();
        if (!verifier) {
            if (peekSession()) return { status: 'signed-in' };
            throw new AtprotoLoginError(
                'Sign-in expired before it completed. Please try again.',
                'missing_verifier',
            );
        }

        const base = requireWebUrl();

        // Redeem the one-time code. The verifier proves this is the same app
        // that started the flow.
        const exchangeRes = await postJson(`${base}/api/v1/atproto/exchange-code`, {
            code: params.code,
            verifier,
        });
        await clearPendingVerifier();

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

        // Persisting the session IS the sign-in. `saveSession` notifies
        // `AuthProvider`, which is what moves the app off the login screen.
        const { accessToken, accessExpiresAt, refreshToken, user } = exchange.data.data;
        await saveSession({
            accessToken,
            accessExpiresAt,
            refreshToken,
            user: { uid: user.uid },
        });
        if (pendingAccount) await rememberLastAccount(pendingAccount);
        pendingAccount = null;
        return { status: 'signed-in' };
    })();

    const entry = { key, promise: run };
    inFlightExchange = entry;
    void run
        .finally(() => {
            if (inFlightExchange === entry) inFlightExchange = null;
        })
        .catch(() => {
            // The caller handles the rejection; this chain only cleans up.
        });
    return run;
}

/** The account last signed in on this device, for the login screen's one-tap row. */
export type LastAccount = Pick<HandleSuggestion, 'handle' | 'displayName' | 'avatar'>;

const LastAccountSchema = z.object({
    handle: z.string().min(1),
    displayName: z.string().optional(),
    avatar: z.string().startsWith('https://').optional(),
});

export async function getLastAccount(): Promise<LastAccount | null> {
    try {
        const raw = await AsyncStorage.getItem(LAST_ACCOUNT_KEY);
        if (!raw) return null;
        const parsed = LastAccountSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * Remember who signed in. Not a credential, only what to show: the handle and,
 * when the typeahead supplied them, the name and avatar. A later write for the
 * same handle keeps the profile bits it does not carry.
 */
async function rememberLastAccount(account: LastAccount): Promise<void> {
    try {
        const previous = await getLastAccount();
        // Undefined fields dropped first, so they do not erase what was kept.
        const defined = Object.fromEntries(Object.entries(account).filter(([, v]) => v !== undefined));
        const merged = previous?.handle === account.handle ? { ...previous, ...defined } : defined;
        await AsyncStorage.setItem(LAST_ACCOUNT_KEY, JSON.stringify(merged));
    } catch {
        // Best-effort: the login screen just shows no remembered account.
    }
}


/**
 * Run the full sign-in. Resolves `'cancelled'` if the user dismissed the
 * browser; throws `AtprotoLoginError` otherwise.
 */
export async function signInWithAtproto(
    rawHandle: string,
    /** Name and avatar, when the handle was picked from the typeahead. */
    profile?: Omit<LastAccount, 'handle'>,
): Promise<AtprotoLoginResult> {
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

    // Persist before launching the browser so `app/auth/callback.tsx` can
    // complete the exchange if Android's `openAuthSessionAsync` loses the
    // AppState-vs-Linking race or the OS restarts the process.
    await storePendingVerifier(verifier);
    pendingAccount = { handle, ...profile };

    // 2. Hand off to the browser for PDS consent. Resolves when the browser
    //    navigates to AUTH_CALLBACK_URL — which apps/web's callback redirects
    //    to, and app.json's intent filter claims.
    const browserResult = await WebBrowser.openAuthSessionAsync(
        authorize.data.data.url,
        AUTH_CALLBACK_URL,
    );

    if (browserResult.type !== 'success') {
        // 'cancel' (user dismissed) and 'dismiss' (programmatic, or Android
        // AppState firing before Linking delivers the deep link). Keep the
        // pending verifier intact so `app/auth/callback.tsx` can still redeem
        // the callback if it arrives right after.
        return { status: 'cancelled' };
    }

    const callback = parseCallbackUrl(browserResult.url);
    if (callback.status === 'error') {
        return completeAtprotoCallback({ error: callback.reason });
    }

    return completeAtprotoCallback({ code: callback.code });
}
