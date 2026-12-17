/**
 * Cross-bundle slots for the resolvers apps inject at server startup.
 *
 * ## Why this exists (do not "simplify" it back to a module-level `let`)
 *
 * `setRouteResolver` / `setBearerTokenResolver` are called once from apps/web's
 * `instrumentation.ts` and read later from an RSC render. A module-level `let`
 * looks like the obvious home for that, and it is what shipped in #794 — but a
 * module-level binding is only a singleton within ONE webpack bundle, and a Next
 * production build emits several.
 *
 * Verified against a real `next build` (2026-08-05): the compiled
 * `server-proxy-http` module appears in THREE independent bundles —
 * `.next/server/instrumentation.js`, `.next/server/edge-instrumentation.js`, and
 * `.next/server/chunks/3025.js` (the copy `app/(dashboard)/page.js` actually
 * loads). `register()` therefore set the resolver on the instrumentation copy
 * while every render read the chunk copy, where it was still `null`.
 *
 * The failure was silent and total: `resolveBearerToken()` returns `null` when
 * unregistered — the correct default for an anonymous surface like apps/public —
 * so instead of erroring, apps/web sent every upstream BFF call with no
 * `Authorization` header. That 401'd every authenticated read and bounced signed-in
 * users into `/onboard?error=invalid_profile`, i.e. a full dashboard lockout that
 * no test caught, because under vitest all importers share one module instance.
 *
 * `globalThis` is the one slot every bundle in a runtime genuinely shares, so the
 * state lives there and this module holds only the accessor. Each runtime (Node,
 * Edge) gets its own global and runs its own `register()`, which is correct — a
 * resolver reading `next/headers` is only valid within its own runtime anyway.
 *
 * Keyed with `Symbol.for` so the slot survives this module itself being
 * duplicated across bundles (the whole problem being solved) without risking a
 * collision with an unrelated global.
 */

type Registry = {
    routeResolver?: (() => string | Promise<string>) | null;
    bearerTokenResolver?: (() => string | null | Promise<string | null>) | null;
    clientIpResolver?: (() => string | null | Promise<string | null>) | null;
};

const REGISTRY_KEY = Symbol.for('@vox-pop/bff-client.runtime-registry');

type GlobalWithRegistry = typeof globalThis & { [REGISTRY_KEY]?: Registry };

/**
 * The process-wide registry, created on first access.
 *
 * Returns the live object (never a copy) so a write through one bundle's copy of
 * this module is visible to every other.
 */
export function runtimeRegistry(): Registry {
    const g = globalThis as GlobalWithRegistry;
    if (!g[REGISTRY_KEY]) {
        g[REGISTRY_KEY] = {};
    }
    return g[REGISTRY_KEY];
}

/**
 * Drop all registered resolvers. Test-only — lets a suite assert the
 * unregistered (anonymous) default without leaking state into the next file,
 * which module-level state used to give for free via `vi.resetModules()`.
 */
export function resetRuntimeRegistry(): void {
    const g = globalThis as GlobalWithRegistry;
    delete g[REGISTRY_KEY];
}
