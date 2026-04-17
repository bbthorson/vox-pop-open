import 'server-only';

/**
 * Construct-on-first-access wrapper, used by the peer-service composition
 * shims (prompts/users/replies/organizations). All four participate in a
 * module-load cycle with `core-services-firebase.ts` (which imports each
 * concrete singleton to build the `CoreServices` binding). Eager singleton
 * construction at module load reads `firebaseCoreServices` while it is
 * still TDZ during the cycle → the exact failure mode documented in the
 * "Module-load pitfall" section of `specs/decoupling-migration.md`.
 *
 * The Proxy defers the construction to the first method access. By the
 * time any method on the returned object is actually called, every module
 * has finished loading and `firebaseCoreServices` is safe to read.
 *
 * feeds.ts, rss.ts, and hydration.ts do NOT need this — they are either
 * downstream of the cycle (feeds) or their construction doesn't read
 * `firebaseCoreServices` eagerly (rss, hydration).
 */
export function lazySingleton<T extends object>(factory: () => T): T {
    let instance: T | undefined;
    return new Proxy({} as T, {
        get(_target, prop, receiver) {
            if (!instance) instance = factory();
            return Reflect.get(instance, prop, receiver);
        },
    });
}
