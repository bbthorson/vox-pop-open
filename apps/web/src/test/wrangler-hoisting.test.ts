import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

// @vitest-environment node

/**
 * The lockfile must keep exactly one copy of `wrangler`, hoisted at the root.
 *
 * This is a post-mortem on #971, and it guards a failure that NOTHING else in
 * this repo can see — not typecheck, not lint, not the test suite, and not a
 * local build.
 *
 * ## What happened
 *
 * #971 bumped wrangler 4.125 -> 4.131 alongside `@opennextjs/cloudflare`
 * 1.20.4 -> 1.20.6, and the apps/web Cloudflare build died with:
 *
 *     ERR_MODULE_NOT_FOUND: Cannot find package 'wrangler'
 *     imported from node_modules/@opennextjs/cloudflare/dist/cli/commands/
 *     populate-cache.js
 *
 * Not a version incompatibility — a tree-shape inversion. `@astrojs/cloudflare`
 * (apps/public) pulls `@cloudflare/vite-plugin`, which depends on wrangler at an
 * EXACT version rather than a range. That exact pin owns the hoisted
 * `node_modules/wrangler`, so the moment the workspaces asked for anything newer
 * npm could not dedupe: it kept the pinned version at the root and nested a
 * second copy under all five apps. The adapter bump then hoisted
 * `@opennextjs/cloudflare` to the root — the one place where the only reachable
 * wrangler belonged to apps/public's subtree.
 *
 * ## Why only CI could catch it, and why that is not good enough
 *
 * A full `npm install` produces BOTH copies, so everything local passes. The
 * break needs `npm ci --workspace=apps/web` — what ci.yml and Workers Builds
 * actually run — which installs neither apps/public nor the root copy that
 * belongs to it. Both real Workers Builds failed while `build` stayed green.
 *
 * That is the same asymmetry the `--include-workspace-root` comment in
 * `.github/workflows/ci.yml` was written about: a mirror that installs more
 * than the deploy does is not a mirror. This test moves the signal earlier, to
 * a plain `npm run test`, so the tree shape is checked without needing a
 * scoped install to reproduce it.
 *
 * ## Why "exactly one, at the root" is the right invariant
 *
 * A single hoisted copy is reachable by walking up from anywhere in the tree,
 * so it does not matter where npm decides to place `@opennextjs/cloudflare` —
 * which is the detail that actually moved in #971 and the detail nothing
 * declares or controls. Any second copy means npm gave up on deduping, and the
 * shape becomes dependent on which workspaces a given install happens to
 * include.
 *
 * ⚠️ Note the sibling guard: `next-package-lockstep.test.ts` would NOT have
 * caught #971. There the declared range and the resolved version agreed
 * perfectly — every copy was the version its workspace asked for. The defect
 * was where those copies sat, which is a different property needing a
 * different assertion.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// `apps/web/src/test/` -> repo root. Resolved from this file rather than
// `process.cwd()`, which differs between a root-invoked and a workspace-invoked
// vitest run (see docs-coverage.test.ts).
const REPO_ROOT = path.resolve(__dirname, '../../../..');

type LockEntry = { version?: string; dependencies?: Record<string, string> };

const lock: { packages: Record<string, LockEntry> } = JSON.parse(
    fs.readFileSync(path.resolve(REPO_ROOT, 'package-lock.json'), 'utf8'),
);

/** Every installed copy of `wrangler`, by its path in the lockfile. */
const wranglerEntries = Object.entries(lock.packages).filter(([key]) =>
    /(?:^|\/)node_modules\/wrangler$/.test(key),
);

/**
 * What `@cloudflare/vite-plugin` requires, read live rather than hard-coded.
 *
 * It is the transitive that caps wrangler for the whole tree, and it is the
 * thing that will eventually unblock raising the pin — so a failure here should
 * report what it currently demands instead of sending the reader to go find it.
 */
function vitePluginWranglerPin(): string | undefined {
    const entry = Object.entries(lock.packages).find(([key]) =>
        /(?:^|\/)node_modules\/@cloudflare\/vite-plugin$/.test(key),
    );
    return entry?.[1]?.dependencies?.wrangler;
}

/** Workspaces (not installed deps) that declare wrangler, read from disk. */
function wranglerDeclarations(): Array<{ workspace: string; range: string }> {
    const out: Array<{ workspace: string; range: string }> = [];
    for (const key of Object.keys(lock.packages)) {
        if (key.includes('node_modules')) continue;
        const manifestPath = path.resolve(REPO_ROOT, key, 'package.json');
        if (!fs.existsSync(manifestPath)) continue;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const range = manifest.dependencies?.wrangler ?? manifest.devDependencies?.wrangler;
        if (range) out.push({ workspace: key || '<root>', range });
    }
    return out;
}

describe('wrangler stays deduped to a single hoisted copy', () => {
    it('the lockfile has exactly one wrangler, at the root', () => {
        const pin = vitePluginWranglerPin();
        const paths = wranglerEntries.map(([key, entry]) => `${key} (${entry.version})`);

        expect(
            paths,
            'wrangler must resolve to ONE hoisted copy. Extra nested copies mean npm could ' +
                'not dedupe — usually because a workspace asked for a version that disagrees ' +
                `with @cloudflare/vite-plugin's transitive pin (currently ${pin ?? 'unknown'}), ` +
                'which owns the root slot via @astrojs/cloudflare in apps/public.\n\n' +
                'This breaks the DEPLOY and only the deploy: a full `npm install` has every ' +
                'copy, so local checks pass, while `npm ci --workspace=apps/web` installs ' +
                'neither apps/public nor the root copy belonging to it, and ' +
                '@opennextjs/cloudflare cannot resolve wrangler. See #971.',
        ).toEqual([`node_modules/wrangler (${wranglerEntries[0]?.[1]?.version ?? '?'})`]);
    });

    it('every workspace declaring wrangler declares the same range', () => {
        const declarations = wranglerDeclarations();
        const ranges = [...new Set(declarations.map((d) => d.range))];
        const pin = vitePluginWranglerPin();

        expect(
            ranges.length <= 1 ? [] : declarations.map((d) => `${d.workspace}: ${d.range}`),
            'Divergent wrangler ranges are what force npm to nest copies. Keep all five ' +
                `workspaces on one range matching @cloudflare/vite-plugin's pin (${pin ?? 'unknown'}). ` +
                'When that pin moves, raise them together in one commit — and verify with ' +
                '`npm ci --workspace=apps/web`, because a plain install cannot see this break.',
        ).toEqual([]);
    });
});
