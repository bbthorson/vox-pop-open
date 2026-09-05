/**
 * Resolve this deployable's system-auth secret.
 *
 * ## The split, from the caller's side
 *
 * The BFF used to accept one flat `SYSTEM_AUTH_TOKEN` on every
 * `/api/v1/system/*` route, which meant apps/public — whose entire system-auth
 * need is `system/rate-limit/check` — held a secret that also minted creator
 * sessions and granted paid tiers. The BFF now identifies the caller by *which*
 * secret it presents and checks that caller against a per-route allowlist
 * (`apps/vox-pop-api/src/middleware/system-auth.ts`).
 *
 * So each Worker should present its own secret. Until one is provisioned it
 * falls back to the legacy shared value, which the BFF still accepts as any
 * caller — that fallback is what lets the allowlist ship first and the secrets
 * be rotated one deployable at a time, rather than all four in lockstep.
 *
 * ## Why this takes a list
 *
 * Most callers name exactly one caller id. `rate-limit.ts` is the exception: it
 * is shared source, compiled into both the apps/web Worker and the apps/public
 * one, and has no way to ask which it is at runtime. Naming both is honest and
 * correct — a given deployment sets one of the two, and both are on that
 * route's allowlist anyway, so the order only decides which name wins in the
 * impossible case that a Worker holds both.
 */
export function resolveSystemAuthToken(callers: readonly string[]): string | undefined {
    for (const caller of callers) {
        const value = process.env[`SYSTEM_AUTH_TOKEN_${caller.toUpperCase()}`]?.trim();
        if (value) return value;
    }
    return process.env.SYSTEM_AUTH_TOKEN?.trim() || undefined;
}
