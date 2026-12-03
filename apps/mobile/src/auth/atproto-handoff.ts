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

export type CallbackResult =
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
export const AUTH_CALLBACK_URL = 'voxpop://auth/callback';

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
