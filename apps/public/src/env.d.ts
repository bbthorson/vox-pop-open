/// <reference types="astro/client" />

/**
 * `.wasm` imports. The Cloudflare adapter's module loader turns these into a
 * `WebAssembly.Module` (a separate emitted asset in the build, base64-inlined
 * in dev) — see `lib/og/render-card.ts`, which imports resvg's payload this
 * way. TypeScript has no idea, hence the ambient declaration.
 */
declare module '*.wasm' {
    const wasmModule: WebAssembly.Module;
    export default wasmModule;
}

/**
 * Workers runtime bindings, as the Cloudflare adapter exposes them.
 *
 * Hand-rolled rather than pulled from `@astrojs/cloudflare`'s `Runtime<Env>`
 * helper, which needs a generated `worker-configuration.d.ts` this app doesn't
 * have. Only what we actually read is declared, and `runtime` is optional
 * because `astro dev` doesn't provide it.
 */
declare namespace App {
    interface Locals {
        runtime?: {
            env?: {
                /** Static-asset binding declared in wrangler.jsonc. */
                ASSETS?: { fetch(request: Request): Promise<Response> };
            };
        };
    }
}
