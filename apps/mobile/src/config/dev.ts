/**
 * Local-development configuration.
 *
 * Everything here exists to serve one thing: the `__DEV__` dev-login button on
 * the sign-in screen (see `src/auth/dev-login.ts`). That button lets Phases 3–6
 * — the replies inbox, prompts, relationships, settings — be built and demoed
 * against real seeded data *before* the AT-Proto OAuth handoff of Phase 2
 * exists, so the riskiest phase stops blocking every other phase.
 *
 * **Kept free of react-native imports on purpose.** The URL derivation below is
 * the part with edge cases worth pinning, and vitest here runs in a node
 * environment with no React Native transform (see vitest.config.ts). Anything
 * that touches `@react-native-firebase` or `__DEV__` lives in the auth module
 * instead, which keeps this file testable.
 */

/** The Firebase Auth emulator's port, per firebase.json's `emulators.auth`. */
const AUTH_EMULATOR_PORT = 9099;

/**
 * The apps/web origin. Distinct from `EXPO_PUBLIC_API_URL` (the BFF): the
 * dev-login route and the Phase-2 AT-Proto `authorize-login`/`exchange-code`
 * routes are same-origin Next handlers that live on apps/web, not on the BFF.
 *
 * On a physical device this MUST be the LAN IP of the machine running the
 * stack. `localhost` there is the *phone's* loopback.
 */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? '').replace(/\/$/, '');

/**
 * Mirrors apps/web's `NEXT_PUBLIC_USE_FIREBASE_EMULATOR`. Opt-in rather than
 * inferred, because a dev build pointed at a deployed BFF and real Firebase is
 * a legitimate setup — silently redirecting its auth traffic at a
 * non-existent emulator would break sign-in with a confusing network error.
 */
export const USE_FIREBASE_EMULATOR = process.env.EXPO_PUBLIC_USE_FIREBASE_EMULATOR === 'true';

/**
 * Derive the Auth emulator's URL from the apps/web origin.
 *
 * `npm run dev:stack` runs the emulators, the BFF and apps/web on one machine,
 * so the host that serves apps/web is the host that serves the emulator. Reusing
 * `EXPO_PUBLIC_WEB_URL` means there is one address to get right instead of two —
 * and the LAN-IP-not-localhost rule only has to be learned once.
 *
 * Two things constrain the output:
 *
 * 1. **`http://` only.** `auth().useEmulator()` parses with
 *    `/^http:\/\/([\w\d-.]+):(\d+)$/` and throws otherwise. So an `https` web
 *    origin — which is what Phase 2's ngrok/cloudflared tunnel needs, since the
 *    PDS has to reach the OAuth callback — cannot be derived from. That returns
 *    `null` here, and the explicit override is the way through.
 * 2. **Any port on the input is discarded**, not preserved: apps/web is :3000,
 *    the emulator is :9099.
 *
 * Note that RNFirebase itself remaps `localhost`/`127.0.0.1` to `10.0.2.2` on
 * Android so the *emulator* case works unattended; that remap does not apply to
 * our own `fetch` calls, which is the other half of why a LAN IP is the correct
 * value to configure.
 *
 * @param webUrl   the apps/web origin, e.g. `http://192.168.1.10:3000`
 * @param override an explicit `host:port` or full URL, wins outright
 * @returns a `http://host:port` URL, or null when neither source yields one
 */
export function deriveAuthEmulatorUrl(webUrl: string, override?: string): string | null {
    const explicit = (override ?? '').trim();
    if (explicit.length > 0) {
        // Accept both `host:port` (the shape of FIREBASE_AUTH_EMULATOR_HOST
        // everywhere else in the repo) and a full `http://host:port`.
        const normalized = /^https?:\/\//.test(explicit) ? explicit : `http://${explicit}`;
        return /^http:\/\/[\w.-]+:\d+$/.test(normalized) ? normalized : null;
    }

    // Deliberately a regex and not `new URL()`. React Native's URL polyfill is
    // partial and has historically disagreed with the browser on `hostname` for
    // bare-IP origins; this only needs the host, and the shape is known.
    const match = /^http:\/\/([\w.-]+)(?::\d+)?$/.exec(webUrl.trim());
    if (!match) return null;
    return `http://${match[1]}:${AUTH_EMULATOR_PORT}`;
}

/** Resolved once at module load; `null` when no usable emulator address exists. */
export const AUTH_EMULATOR_URL = USE_FIREBASE_EMULATOR
    ? deriveAuthEmulatorUrl(WEB_URL, process.env.EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST)
    : null;

/**
 * Whether dev-login can work at all.
 *
 * All three conditions are the route's own preconditions, not ours:
 * `apps/web/src/app/api/auth/dev-login/route.ts` returns 404 unless it is
 * running in development against the Auth emulator, and the custom token it
 * mints is signed by that emulator — so a client pointed at production Firebase
 * would reject it. There is no configuration where two of these three are
 * useful.
 *
 * This is *not* gated on `__DEV__`; that belongs at the call site, where Metro's
 * dead-code elimination can strip the branch from a production bundle.
 */
export const DEV_LOGIN_CONFIGURED =
    WEB_URL.length > 0 && USE_FIREBASE_EMULATOR && AUTH_EMULATOR_URL !== null;
