/**
 * Facts about the environment the process is running in.
 *
 * These live here rather than in a storage bootstrap because they are not facts
 * about storage, and routes that only need to ask "is this the local stack?"
 * should not import a storage module to do it.
 */

/**
 * True when the process is wired to the local dev stack.
 *
 * `VOXPOP_LOCAL_DEV` is set by `npm run dev:stack` and by nothing that
 * deploys, which is what makes it usable as a hard gate on dev-only endpoints.
 * It means "this is the local stack" and nothing more. (It was named
 * `VOXPOP_USE_EMULATOR` until the Firebase emulators it was coined for were
 * long gone.)
 */
export function isLocalDevStack(): boolean {
    if (isProduction()) return false;
    return process.env.VOXPOP_LOCAL_DEV === 'true';
}

/**
 * True when this is a production deployment.
 *
 * The asymmetry with `isLocalDevStack()` is deliberate and worth stating, because
 * the two are used for opposite jobs. This one **locks** things — it is what
 * `lib/ports/bindings.ts` asks before refusing a non-durable fallback — so it
 * must be false only when it is certain, and an unset `NODE_ENV` correctly reads
 * as "not production". `isLocalDevStack()` **unlocks** dev-only endpoints, so it
 * demands a variable that nothing which deploys ever sets.
 *
 * Note what is NOT here: an `isDevelopment()` returning `NODE_ENV !== 'production'`.
 * That reads like the safe spelling and is the opposite — an unset or misspelled
 * `NODE_ENV` on a real deployment would unlock every gate written against it.
 * Dev-only capabilities gate on `isLocalDevStack()` instead.
 */
export function isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
}

/**
 * True when the BFF's per-IP rate limits should be skipped.
 *
 * Only for the Playwright e2e stack (`apps/web/playwright.config.ts` is the one
 * place that sets `VOXPOP_DISABLE_RATE_LIMIT`). Locally every request comes from
 * loopback, which `lib/client-ip.ts` deliberately refuses to key on, so the
 * whole browser suite shares ONE `unknown` bucket and trips `read` (60/min)
 * within a run — the failure then surfaces as a 429 on `/users/me` rendering
 * the settings error page, nothing like its cause.
 *
 * Doubly gated, and both halves are deliberate: the flag alone does nothing
 * unless `isLocalDevStack()` is also true, so it cannot switch limits off on
 * anything that deploys; and `dev:stack` does not set it, so ordinary local
 * development still exercises the limiter.
 */
export function isRateLimitDisabledForLocalStack(): boolean {
    return isLocalDevStack() && process.env.VOXPOP_DISABLE_RATE_LIMIT === 'true';
}
