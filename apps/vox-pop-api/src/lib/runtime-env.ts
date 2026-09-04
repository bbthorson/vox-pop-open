/**
 * Facts about the environment the process is running in.
 *
 * These live here rather than in a storage bootstrap because they are not facts
 * about storage. `isUsingEmulator()` sat in `lib/firebase-admin.ts` for years
 * purely because that is where the variable was first read — so routes with no
 * interest in Firebase (`auth-otp.ts`, `system-dev.ts`) imported the Admin SDK's
 * module graph to ask whether they were in development. That is the kind of
 * incidental coupling that makes a dependency look load-bearing when it is not,
 * and it is on the list of things Phase D has to unpick.
 */

/**
 * True when the process is wired to the local dev stack.
 *
 * `VOXPOP_USE_EMULATOR` is set by `npm run dev:stack` and by nothing that
 * deploys, which is what makes it usable as a hard gate on dev-only endpoints.
 * The name outlived the Firebase emulators it was coined for; it now means
 * "this is the local stack" and nothing more.
 */
export function isUsingEmulator(): boolean {
    if (isProduction()) return false;
    return process.env.VOXPOP_USE_EMULATOR === 'true';
}

/**
 * True when this is a production deployment.
 *
 * The asymmetry with `isUsingEmulator()` is deliberate and worth stating, because
 * the two are used for opposite jobs. This one **locks** things — it is what
 * `lib/ports/bindings.ts` asks before refusing a non-durable fallback — so it
 * must be false only when it is certain, and an unset `NODE_ENV` correctly reads
 * as "not production". `isUsingEmulator()` **unlocks** dev-only endpoints, so it
 * demands a variable that nothing which deploys ever sets.
 *
 * Note what is NOT here: an `isDevelopment()` returning `NODE_ENV !== 'production'`.
 * That reads like the safe spelling and is the opposite — an unset or misspelled
 * `NODE_ENV` on a real deployment would unlock every gate written against it.
 * Dev-only capabilities gate on `isUsingEmulator()` instead.
 */
export function isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
}
