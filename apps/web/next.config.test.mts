// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const configDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Guards the `jose` → WebCrypto pin that keeps the Cloudflare Worker able to
 * sign JWTs. See the long comment on `turbopack.resolveAlias` in
 * `next.config.mjs`.
 *
 * This is worth a test precisely because nothing else catches it: the Node
 * build of jose works fine everywhere we run tests, so a regression here is
 * invisible until Bluesky login 502s in production with `Unable to create JWT`.
 */

/**
 * The config reads `NEXT_BUILD_TARGET` when it is evaluated, so each case
 * re-imports it after stubbing the environment.
 */
async function loadConfig(target?: 'cloudflare') {
    if (target) vi.stubEnv('NEXT_BUILD_TARGET', target);
    vi.resetModules();
    return (await import('./next.config.mjs')).default;
}

/** The alias target for `jose`, as an absolute path, or undefined. */
async function joseAlias(target?: 'cloudflare'): Promise<string | undefined> {
    const config = await loadConfig(target);
    const alias = config.turbopack?.resolveAlias?.jose;
    if (alias === undefined) return undefined;
    expect(typeof alias, 'the jose alias must be a plain path, not a conditional map').toBe('string');
    return path.resolve(configDir, String(alias));
}

describe('next.config Turbopack alias — jose WebCrypto pin', () => {
    it('pins jose to its WebCrypto build for the Cloudflare build', async () => {
        const target = await joseAlias('cloudflare');
        expect(target).toBeDefined();
        // `dist/webapi` on jose >= 6, which ships nothing else; `dist/browser`
        // on the 4.x/5.x dual layout. Asserting the union rather than the
        // version we happen to be on keeps this honest through the next bump —
        // what must never be aliased is `dist/node`, the KeyObject build that
        // workerd cannot sign with.
        expect(target).not.toContain(path.join('dist', 'node'));
        expect(
            target!.includes(path.join('dist', 'webapi')) || target!.includes(path.join('dist', 'browser')),
        ).toBe(true);
        // The aliased file must actually exist, or the bundler resolves to
        // nothing and the failure resurfaces at runtime rather than build time.
        expect(fs.existsSync(target!)).toBe(true);
    });

    it('aliases to the same jose install the app actually resolves', async () => {
        const target = await joseAlias('cloudflare');
        const joseRoot = path.dirname(require.resolve('jose/package.json'));
        expect(target!.startsWith(joseRoot)).toBe(true);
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

    it('leaves jose alone for the Node build', async () => {
        // No NEXT_BUILD_TARGET — this is what `npm run build -w @vox-pop/web`
        // does. Real Node handles the Node build correctly, so pinning there
        // would be a gratuitous behaviour change.
        expect(await joseAlias()).toBeUndefined();
    });

    it('has no webpack() hook, which Turbopack would silently ignore', async () => {
        // The pin lived in a webpack hook until 2026-10-24. Every build but
        // `analyze` now runs Turbopack, which never calls the hook, so anything
        // re-added there would look configured and do nothing. That includes
        // the firebase-admin IgnorePlugin, which is gone, not disabled.
        expect((await loadConfig('cloudflare')).webpack).toBeUndefined();
    });
});

/**
 * The invariant that let the IgnorePlugin go (Drift #8, 2026-08-15).
 *
 * That plugin existed because `output: 'standalone'` traces dynamic imports
 * defensively, so `await import('firebase-admin')` inside a dev-only route was
 * pulled into the deployed bundle even though the guard above it could never
 * pass in production. Deleting the imports is what made the suppression
 * unnecessary — so this asserts the imports, not the plugin.
 *
 * ESLint enforces the same rule and is the faster feedback loop. This is here
 * because the two guards fail differently: lint catches the source line,
 * whereas this catches it having been re-added with an eslint-disable, which is
 * exactly how a "temporary" exemption gets back in.
 */
describe('apps/web holds no Firebase Admin SDK', () => {
    it('has no firebase-admin import anywhere under src/', () => {
        const offenders: string[] = [];
        // Matches static and dynamic imports plus `require`, for both the
        // package and the deleted `@/lib/firebase/admin` wrapper.
        const pattern = /(?:from|import|require)\s*\(?\s*['"](?:firebase-admin(?:\/|['"])|@\/lib\/firebase\/admin['"])/;

        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(full);
                    continue;
                }
                // Scoped to what the ESLint rule covers. The two standalone
                // Node scripts (`src/scripts/seed-dev-data.mjs`,
                // `src/scripts/apply-cors.js`) are the legitimate holders of
                // the devDependency and are deliberately not `.ts`/`.tsx`.
                if (!/\.tsx?$/.test(entry.name)) continue;
                if (pattern.test(fs.readFileSync(full, 'utf8'))) {
                    offenders.push(path.relative(import.meta.dirname, full));
                }
            }
        };

        walk(path.join(import.meta.dirname, 'src'));

        expect(offenders).toEqual([]);
    });
});
