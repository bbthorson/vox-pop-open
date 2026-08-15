import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

import nextConfig from './next.config.mjs';

const require = createRequire(import.meta.url);

/**
 * Guards the `jose` → WebCrypto pin that keeps the Cloudflare Worker able to
 * sign JWTs. See the long comment in `next.config.mjs`'s webpack hook.
 *
 * This is worth a test precisely because nothing else catches it: the Node
 * build of jose works fine everywhere we run tests and everywhere App Hosting
 * runs, so a regression here is invisible until Bluesky login 502s in
 * production with `Unable to create JWT`.
 */

/** Minimal stand-in for the webpack config object Next.js hands the hook. */
function fakeWebpackConfig() {
    return { plugins: [] as unknown[], resolve: { alias: { existing: '/keep/me' } } };
}

/** Minimal stand-in for the `webpack` module Next.js passes in. */
const fakeWebpack = { IgnorePlugin: class IgnorePlugin {} } as unknown as Parameters<
    NonNullable<typeof nextConfig.webpack>
>[1]['webpack'];

function runHook(opts: { isServer: boolean; dev?: boolean }) {
    const config = fakeWebpackConfig();
    // The config's own type is `NextConfig`; the hook is always defined here.
    return nextConfig.webpack!(config, {
        isServer: opts.isServer,
        dev: opts.dev ?? false,
        webpack: fakeWebpack,
    } as never) as ReturnType<typeof fakeWebpackConfig>;
}

describe('next.config webpack hook — jose WebCrypto pin', () => {
    beforeEach(() => {
        vi.unstubAllEnvs();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('pins jose to its WebCrypto build for the Cloudflare server build', () => {
        vi.stubEnv('NEXT_BUILD_TARGET', 'cloudflare');
        const config = runHook({ isServer: true });

        const alias = config.resolve.alias as Record<string, string>;
        // `jose$` — exact match only. A prefix alias would also capture
        // subpath imports, which is not what we want.
        expect(alias.jose$).toBeDefined();
        // `dist/webapi` on jose >= 6, which ships nothing else; `dist/browser`
        // on the 4.x/5.x dual layout. Asserting the union rather than the
        // version we happen to be on keeps this honest through the next bump —
        // what must never be aliased is `dist/node`, the KeyObject build that
        // workerd cannot sign with.
        expect(alias.jose$).not.toContain(path.join('dist', 'node'));
        expect(
            alias.jose$.includes(path.join('dist', 'webapi')) ||
                alias.jose$.includes(path.join('dist', 'browser')),
        ).toBe(true);
        // The aliased file must actually exist, or webpack resolves to nothing
        // and the failure resurfaces at runtime rather than at build time.
        expect(fs.existsSync(alias.jose$)).toBe(true);
        // Aliasing must not clobber whatever Next.js already put there.
        expect(alias.existing).toBe('/keep/me');
    });

    it('aliases to the same jose install the app actually resolves', () => {
        vi.stubEnv('NEXT_BUILD_TARGET', 'cloudflare');
        const config = runHook({ isServer: true });

        const alias = config.resolve.alias as Record<string, string>;
        const joseRoot = path.dirname(require.resolve('jose/package.json'));
        expect(alias.jose$.startsWith(joseRoot)).toBe(true);
    });

    it('still covers @atproto/jwk-jose, whose nested jose keeps the dual layout', () => {
        // The alias is keyed on the request, not the issuer, so it also
        // redirects atproto's `import ... from 'jose'`. That is the whole
        // reason it survives the v6 bump: our jose no longer ships a Node
        // build, but atproto's pinned jose@5 still does, and resolving THAT
        // one is what 502'd Bluesky login before PR #858.
        //
        // If this package ever drops to a single WebCrypto build too, the pin
        // has no remaining job and can go.
        const atprotoEntry = require.resolve('@atproto/jwk-jose');
        const atprotoJose = require.resolve('jose', {
            paths: [path.dirname(atprotoEntry)],
        });

        // Guard the premise, not the workaround. Left un-aliased, atproto's
        // import resolves to a DIFFERENT jose install than ours...
        expect(atprotoJose).not.toBe(require.resolve('jose'));
        // ...and lands on `dist/node` — the KeyObject build that throws
        // `Unable to create JWT` on workerd. If either assertion stops holding,
        // the pin's job has changed and the comment above it is now a lie.
        expect(atprotoJose).toContain(path.join('dist', 'node'));
    });

    it('leaves jose alone for the App Hosting build', () => {
        // No NEXT_BUILD_TARGET — this is what `npm run build -w @vox-pop/web`
        // does. Real Node handles the Node build correctly, so pinning there
        // would be a gratuitous behaviour change on the deploy that works.
        const config = runHook({ isServer: true });
        expect((config.resolve.alias as Record<string, string>).jose$).toBeUndefined();
    });

    it('leaves jose alone for the client bundle', () => {
        vi.stubEnv('NEXT_BUILD_TARGET', 'cloudflare');
        const config = runHook({ isServer: false });
        expect((config.resolve.alias as Record<string, string>).jose$).toBeUndefined();
    });

    it('still ignores firebase-admin on production server builds', () => {
        const config = runHook({ isServer: true, dev: false });
        expect(config.plugins).toHaveLength(1);
    });
});
