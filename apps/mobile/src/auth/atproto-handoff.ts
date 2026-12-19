/**
 * Pure helpers for the AT-Proto login handoff.
 *
 * **Kept free of react-native / expo imports on purpose**, same as
 * `config/dev.ts`: vitest runs in a node environment with no React Native
 * transform (see vitest.config.ts), so anything importable here is testable.
 * The orchestration that actually touches `expo-crypto` and `expo-web-browser`
 * lives in `atproto-login.ts` and is not unit-tested — the parsing and encoding
 * below is where the edge cases are.
 */

/**
 * Hex-encode random bytes into the handoff verifier.
 *
 * Hex rather than base64url because React Native has no dependable `btoa` and
 * the encoding does not need to be compact — it only has to be unguessable and
 * URL-safe. 32 bytes becomes 64 chars, comfortably over the 32-char floor both
 * apps/web's `authorize-login` and the BFF's handoff store enforce.
 */
export function encodeVerifier(bytes: Uint8Array): string {
    let out = '';
    for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
    return out;
}

type CallbackResult =
    | { status: 'ok'; code: string }
    | { status: 'error'; reason: string };

/**
 * Pull the `code` (or `error`) out of the `voxpop://auth/callback?…` URL the
 * in-app browser landed on.
 *
 * Deliberately a manual parse rather than `new URL()`. React Native's URL
 * polyfill is partial and has historically disagreed with the browser on
 * custom-scheme URLs. Only the query string is needed, and its shape is known
 * because apps/web's callback builds it.
 */
const AUTH_CALLBACK_URL = 'voxpop://auth/callback';

export function parseCallbackUrl(url: string): CallbackResult {
    if (!url.startsWith(`${AUTH_CALLBACK_URL}?`) && url !== AUTH_CALLBACK_URL) {
        return { status: 'error', reason: 'invalid_callback_url' };
    }
    const queryStart = url.indexOf('?');
    if (queryStart === -1) return { status: 'error', reason: 'missing_params' };

    // Stop at a fragment if one somehow appears — params never live past it.
    const query = url.slice(queryStart + 1).split('#')[0];

    const params = new Map<string, string>();
    for (const pair of query.split('&')) {
        if (!pair) continue;
        const eq = pair.indexOf('=');
        const rawKey = eq === -1 ? pair : pair.slice(0, eq);
        const rawValue = eq === -1 ? '' : pair.slice(eq + 1);
        try {
            params.set(decodeURIComponent(rawKey), decodeURIComponent(rawValue));
        } catch {
            // A malformed percent-escape throws; skip the pair rather than
            // failing the whole callback over one unreadable param.
        }
    }

    // Check `error` first. If apps/web sent one, any `code` alongside it is not
    // a credential we should try to spend.
    const error = params.get('error');
    if (error) return { status: 'error', reason: error };

    const code = params.get('code');
    if (!code) return { status: 'error', reason: 'missing_code' };

    return { status: 'ok', code };
}

/**
 * Turn whatever the user typed into a handle the PDS lookup will accept.
 *
 * Trims, drops a leading `@` (people type it — it is not part of the handle),
 * strips an `at://` prefix, and lowercases. Handle *validity* is not decided
 * here; the PDS resolves it and `authorize-login` surfaces the failure.
 */
export function normalizeHandle(input: string): string {
    return input.trim().replace(/^at:\/\//, '').replace(/^@/, '').toLowerCase();
}

/**
 * The text shown for a `voxpop://auth/callback?error=<reason>` deep link.
 *
 * The reasons are apps/web's vocabulary (`lib/atproto/auth.ts` and
 * `lib/atproto/mobile-handoff.ts`), plus this file's own parse failures. The
 * reason code is appended to every message that is not the user's own doing:
 * the deep link is the only place it surfaces on the device, and one flat
 * "did not complete" for every cause gave nothing to go on when it failed.
 */
const CALLBACK_ERROR_MESSAGES: Record<string, string> = {
    pds_error: 'Bluesky refused the sign-in.',
    invalid_session: 'Sign-in could not be verified. It may have taken too long.',
    state_unknown: 'Sign-in expired or was already used.',
    state_reused: 'Sign-in was answered twice before it finished.',
    flow_mismatch: 'Sign-in came back to the wrong place.',
    issuer_mismatch: 'Sign-in came back from a different server than it started on.',
    signin_exception: 'Bluesky signed you in, but something failed on our side.',
    signin_failed: 'Bluesky signed you in, but we could not find or create your account.',
    misconfig: 'Bluesky signed you in, but the server is misconfigured and cannot start a session.',
    transport: 'Bluesky signed you in, but our server could not be reached.',
    mint_shape: 'Bluesky signed you in, but we could not start your session.',
    handoff_failed: 'Bluesky signed you in, but we could not hand the session to the app.',
    account_disabled: 'This account has been disabled. Contact support if you think this is a mistake.',
    account_deactivated: 'This account was deactivated. Contact support if you want it restored.',
};

/** Reasons where retrying is pointless, so the message does not suggest it. */
const FINAL_REASONS = new Set(['account_disabled', 'account_deactivated', 'misconfig']);

export function callbackErrorMessage(reason: string): string {
    const known = CALLBACK_ERROR_MESSAGES[reason];
    if (known && FINAL_REASONS.has(reason)) return known;
    const base = known ?? 'Bluesky sign-in did not complete.';
    return `${base} Please try again. (${reason})`;
}

/** One account from Bluesky's handle typeahead. */
export interface HandleSuggestion {
    did: string;
    handle: string;
    displayName?: string;
    avatar?: string;
}

const TYPEAHEAD_URL = 'https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead';

/**
 * Handle typeahead from Bluesky's public AppView, the same endpoint apps/web's
 * sign-in widget uses (`@bbthorson/atproto-cf-auth`'s `searchHandles`). Ported
 * rather than imported: that package's client entry is written for the DOM,
 * and this is twenty lines.
 *
 * It sends what the person types to Bluesky as they type, as Bluesky's own
 * sign-in does. Never throws: a failed lookup just means no suggestions.
 */
export async function searchHandles(
    query: string,
    options: { limit?: number; signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<HandleSuggestion[]> {
    const q = normalizeHandle(query);
    if (q.length < 2) return [];
    const url = `${TYPEAHEAD_URL}?q=${encodeURIComponent(q)}&limit=${options.limit ?? 5}`;
    const doFetch = options.fetch ?? fetch;
    try {
        const res = await doFetch(url, options.signal ? { signal: options.signal } : {});
        if (!res.ok) return [];
        return parseTypeahead(await res.json());
    } catch {
        return [];
    }
}

/** Exported for tests. Drops any actor without a did and handle. */
export function parseTypeahead(body: unknown): HandleSuggestion[] {
    if (typeof body !== 'object' || body === null || !('actors' in body)) return [];
    const { actors } = body as { actors: unknown };
    if (!Array.isArray(actors)) return [];
    return actors.flatMap((actor: unknown): HandleSuggestion[] => {
        if (typeof actor !== 'object' || actor === null) return [];
        const a = actor as Record<string, unknown>;
        if (typeof a.did !== 'string' || typeof a.handle !== 'string') return [];
        if (a.handle === 'handle.invalid') return [];
        const avatar = typeof a.avatar === 'string' && a.avatar.startsWith('https://') ? a.avatar : undefined;
        const displayName = typeof a.displayName === 'string' && a.displayName ? a.displayName : undefined;
        return [
            {
                did: a.did,
                handle: a.handle,
                ...(displayName ? { displayName } : {}),
                ...(avatar ? { avatar } : {}),
            },
        ];
    });
}
