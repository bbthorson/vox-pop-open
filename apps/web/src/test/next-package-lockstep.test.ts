import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';

// @vitest-environment node

/**
 * Teeth for the `//@next-packages` note in `apps/web/package.json`.
 *
 * That note says every `@next/*` dependency is part of `next` and must carry
 * the same range, and explains what breaks when they drift: `@next/env` is here
 * rather than dotenv precisely so `src/scripts/generate-sw.js` can call
 * `loadEnvConfig()` and build the service worker from THE SAME env values
 * `next build` will use. The moment the two disagree about .env precedence they
 * stop being the same values, `generate-sw.js` warns and writes an empty string
 * rather than failing, and the symptom is push notifications quietly not
 * working in production.
 *
 * Until this file existed that note was a convention, and conventions rot. It
 * had already been violated twice by the time this was written — #965 moved
 * `@next/env` to ^15.5.25 and #971 moved `@next/eslint-plugin-next`, both while
 * `next` stayed on ^15.5.24, and both inside dependency GROUPS where nobody was
 * reading the individual lines. #977 repaired it. This stops the third time.
 *
 * It did not stop the third time. #988 and #989 re-split the family four
 * commits later, from the same groups — this file caught both, which is the
 * system working, but the PRs should never have been proposed in that shape.
 * #992 bumped the family to 15.5.25 and excluded it from the groups, so these
 * now arrive as individual PRs instead of an unread line in a sweep.
 *
 * ## What this file missed, and why the membership is a list now
 *
 * The family is NOT the `@next/` scope. #992 found `eslint-config-next` sitting
 * on ^15.5.24 — a Next-monorepo package on `next`'s version, with no `@next/`
 * prefix, so the `startsWith('@next/')` filter this file originally used had
 * been excusing it the whole time, through the repair it was written to protect.
 * Membership is now `isNextFamily`, an explicit list plus the scope, and it has
 * its own tests at the bottom of this file so narrowing it back fails loudly.
 *
 * ## Why the `@next/*` ignore in dependabot.yml is not enough
 *
 * That ignore covers `version-update:semver-major` only, on the reasoning that
 * within one Next major the ranges overlap and resolve to the same version
 * anyway. Both skews above were PATCHES, so they sailed through it. Widening
 * the ignore to all update-types would freeze `@next/*` even during a genuine
 * Next upgrade, which is the opposite of what the note asks for — they are
 * supposed to move, together, in one commit. A test is the right shape for
 * "these must agree", because it permits the move and forbids the drift.
 *
 * ## Why the third assertion exists
 *
 * Dependabot rewrites a declared range without necessarily re-resolving the
 * lockfile, so `package.json` can claim `^15.5.25` while the lockfile still
 * installs `15.5.24`. `npm ci` does NOT object to that — verified against a
 * clean clone of master — because it installs what the lock says, even where
 * the lock's own resolved entry cannot satisfy the range recorded beside it.
 * That is how the skew stayed invisible: the ranges had drifted, but the
 * installed versions still matched, so nothing misbehaved and nothing failed.
 * A latent skew, waiting for the next thing that re-resolves the tree.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// `apps/web/src/test/` -> repo root. Resolved from this file rather than
// `process.cwd()` for the reason docs-coverage.test.ts documents: vitest is
// invoked both from the repo root and from `apps/web/`, and cwd differs.
const REPO_ROOT = path.resolve(__dirname, '../../../..');
const LOCKFILE = path.resolve(REPO_ROOT, 'package-lock.json');

type Manifest = {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
};

type LockPackages = Record<string, Manifest & { version?: string }>;

const lock: { packages: LockPackages } = JSON.parse(fs.readFileSync(LOCKFILE, 'utf8'));

/**
 * Workspace manifests: located via the lockfile, but READ FROM DISK.
 *
 * The lockfile's top-level `packages` keys are the workspaces themselves (""
 * for the root, "apps/web", "packages/shared", …) alongside every installed
 * dependency under a `node_modules/` path. Filtering out the latter is a
 * reliable way to enumerate the workspaces — better than a directory walk,
 * which would also find stray package.json files npm does not consider part of
 * the tree.
 *
 * ⚠️ The RANGES, though, are read from the real package.json, not from the
 * lockfile's copy of them. That copy is a mirror npm refreshes on install, so
 * trusting it would make this test blind to exactly the state CI most needs to
 * catch: a package.json edited without a matching `npm install`. The first
 * draft of this file read the mirror, and a deliberately introduced skew went
 * undetected — the test passed while apps/web/package.json was visibly wrong.
 */
const WORKSPACE_KEYS = Object.keys(lock.packages).filter((key) => !key.includes('node_modules'));

const WORKSPACES: Array<[string, Manifest]> = WORKSPACE_KEYS.map((key) => {
    const manifestPath = path.resolve(REPO_ROOT, key, 'package.json');
    return [key, JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Manifest];
});

/** The manifest for a workspace key, as it exists on disk. */
function manifestFor(key: string): Manifest | undefined {
    return WORKSPACES.find(([k]) => k === key)?.[1];
}

/**
 * Is `name` published from the Next monorepo on `next`'s own version number?
 *
 * ⚠️ THE SCOPE IS NOT THE FAMILY. `eslint-config-next` and `create-next-app`
 * ship from the same monorepo with the same version as `next` and the `@next/*`
 * packages, but they carry no `@next/` prefix — so a check written as
 * `startsWith('@next/')` silently excuses them.
 *
 * That was not hypothetical. The first version of this file used the prefix,
 * and `eslint-config-next` sat on ^15.5.24 through the #977 repair and the
 * #978 test that was supposed to make the repair stick; #992 found it while
 * bumping the family to 15.5.25 and moved it with the rest. The dependabot
 * `@next/*` ignore has the same hole, which is why #992 names
 * `eslint-config-next` explicitly in the group exclusions rather than relying
 * on the glob.
 *
 * `create-next-app` is listed although nothing here depends on it: it is a
 * scaffolder someone could plausibly add as a devDependency, and the cost of
 * naming it now is one array entry versus rediscovering this hole a third time.
 */
const NEXT_MONOREPO_EXACT = ['next', 'eslint-config-next', 'create-next-app'];

function isNextFamily(name: string): boolean {
    return NEXT_MONOREPO_EXACT.includes(name) || name.startsWith('@next/');
}

/** Every Next-family declaration across all workspaces. */
function declarations(): Array<{ workspace: string; field: string; name: string; range: string }> {
    const out: Array<{ workspace: string; field: string; name: string; range: string }> = [];
    for (const [key, manifest] of WORKSPACES) {
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
            for (const [name, range] of Object.entries(manifest[field] ?? {})) {
                if (isNextFamily(name)) {
                    out.push({ workspace: key || '<root>', field, name, range });
                }
            }
        }
    }
    return out;
}

/**
 * What the lockfile actually installs for `name` as seen from `workspace`.
 *
 * Mirrors Node resolution: the workspace's own `node_modules` first, then the
 * hoisted root. Returns undefined when the package is not installed, which is
 * a real state for a peer dependency and not a failure.
 */
function resolvedVersion(workspace: string, name: string): string | undefined {
    const candidates = [
        workspace === '<root>' ? null : `${workspace}/node_modules/${name}`,
        `node_modules/${name}`,
    ].filter((c): c is string => c !== null);
    for (const c of candidates) {
        const hit = lock.packages[c];
        if (hit?.version) return hit.version;
    }
    return undefined;
}

/**
 * Does `version` satisfy `range`?
 *
 * Deliberately NOT semver: it is only available here as an undeclared
 * transitive, and reaching for one inside a dependency-hygiene test to check
 * dependency hygiene is the wrong trade. This handles the forms that actually
 * appear on `next` / `@next/*` — an exact pin and a caret — and returns null
 * for anything else so the caller can skip rather than guess. A wildcard or a
 * `||` alternation on these packages would be a deliberate act worth reading,
 * and assertion 1 already forbids the interesting half of it.
 */
function satisfiesCaretOrExact(version: string, range: string): boolean | null {
    if (/^\d+\.\d+\.\d+$/.test(range)) return version === range;

    const caret = range.match(/^\^(\d+)\.(\d+)\.(\d+)$/);
    if (!caret) return null;

    const [, cMajor, cMinor, cPatch] = caret.map(Number);
    const v = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!v) return null; // prerelease etc. — not our business to adjudicate
    const [, vMajor, vMinor, vPatch] = v.map(Number);

    if (vMajor !== cMajor) return false;
    // ^a.b.c admits anything >= a.b.c within the same major.
    if (vMinor !== cMinor) return vMinor > cMinor;
    return vPatch >= cPatch;
}

describe('next and @next/* move in lockstep', () => {
    /**
     * apps/web owns `next`, so its range is the one everything else matches.
     * Asserted rather than assumed: if the Next app is ever renamed or moved,
     * this fails loudly here instead of silently checking nothing.
     */
    const webNext = manifestFor('apps/web')?.dependencies?.next;

    it('apps/web declares next (the range everything else is measured against)', () => {
        expect(webNext, 'apps/web/package.json must declare `next`').toBeTruthy();
    });

    it('every Next-family range equals next\'s range', () => {
        const offenders = declarations()
            // `next` itself is the reference, not a candidate. Excluding it also
            // spares `packages/bff-client`'s peerDependency, which is `^15` on
            // purpose — a peer range is a compatibility window, not a lockstep
            // declaration, and narrowing it to `next`'s exact range would be
            // wrong.
            .filter((d) => d.name !== 'next')
            .filter((d) => d.range !== webNext)
            .map((d) => `${d.workspace} ${d.field}.${d.name} is "${d.range}", next is "${webNext}"`);

        expect(
            offenders,
            'Every package published from the Next monorepo carries `next`\'s own version ' +
                'number and must carry `next`\'s range — that includes `eslint-config-next`, ' +
                'which has no `@next/` prefix. Bump them together, in one commit, as part of ' +
                'a Next upgrade — see the `//@next-packages` note in apps/web/package.json.',
        ).toEqual([]);
    });

    /**
     * The invariant `generate-sw.js` actually depends on. Ranges agreeing is
     * the means; these two resolving to the same bytes is the end, and it is
     * what breaks push notifications when it stops being true.
     */
    it('next and @next/env resolve to the same version in every workspace that has both', () => {
        const mismatches: string[] = [];
        for (const [key] of WORKSPACES) {
            const workspace = key || '<root>';
            const nextVersion = resolvedVersion(workspace, 'next');
            const envVersion = resolvedVersion(workspace, '@next/env');
            if (!nextVersion || !envVersion) continue;
            if (nextVersion !== envVersion) {
                mismatches.push(`${workspace}: next ${nextVersion} vs @next/env ${envVersion}`);
            }
        }

        expect(
            mismatches,
            '`@next/env` exists here so generate-sw.js reads the same .env precedence ' +
                '`next build` does. Different versions mean different values, and the failure ' +
                'is silent — an empty string in the generated worker, not a build error.',
        ).toEqual([]);
    });

    /**
     * Catches the lockfile half of the problem: a range that was bumped while
     * the lockfile kept the old resolution, so package.json describes something
     * that is not installed. `npm ci` will not catch this — it installs what
     * the lock says and does not re-check the range beside it.
     */
    it('every declared next/@next/* range is satisfied by what the lockfile installs', () => {
        const drifted: string[] = [];
        for (const d of declarations()) {
            const version = resolvedVersion(d.workspace, d.name);
            if (!version) continue; // not installed (peer dep) — nothing to check
            const ok = satisfiesCaretOrExact(version, d.range);
            if (ok === null) continue; // range form we deliberately do not adjudicate
            if (!ok) {
                drifted.push(
                    `${d.workspace} ${d.field}.${d.name} declares "${d.range}" but the lockfile installs ${version}`,
                );
            }
        }

        expect(
            drifted,
            'package.json and package-lock.json disagree about this package. Run `npm install` ' +
                'and commit the regenerated lockfile alongside the range change.',
        ).toEqual([]);
    });
});

/**
 * Guards the guard.
 *
 * The assertions above are only as wide as `isNextFamily`, and the whole reason
 * this file was extended is that its first version was narrower than the family
 * it claimed to cover. A prefix check reads as though it covers everything Next
 * publishes, and `eslint-config-next` quietly proved otherwise for two repairs
 * running. These pin the membership itself, so narrowing it back is a failing
 * test rather than a silent hole.
 */
describe('isNextFamily membership', () => {
    it('covers the packages that carry no @next/ prefix', () => {
        expect(isNextFamily('eslint-config-next')).toBe(true);
        expect(isNextFamily('create-next-app')).toBe(true);
    });

    it('covers next itself and the @next scope', () => {
        for (const name of [
            'next',
            '@next/env',
            '@next/bundle-analyzer',
            '@next/eslint-plugin-next',
            '@next/mdx',
            '@next/third-parties',
        ]) {
            expect(isNextFamily(name), `${name} should be in the family`).toBe(true);
        }
    });

    // The inverse matters as much: a false positive here would demand that an
    // unrelated package carry `next`'s version, which is a failure nobody could
    // satisfy. `next-themes`, `next-auth` and `next-mdx-remote` are the obvious
    // traps — community packages whose names begin with "next" and which
    // version entirely independently.
    it('does not capture unrelated packages whose names merely contain "next"', () => {
        for (const name of [
            'next-themes',
            'next-auth',
            'next-mdx-remote',
            'eslint-config-next-foo',
            '@nextui-org/react',
            'nextra',
        ]) {
            expect(isNextFamily(name), `${name} should NOT be in the family`).toBe(false);
        }
    });

    /**
     * The blind spot in concrete terms: whatever `isNextFamily` covers, the
     * `@next/*` glob alone does not, and that difference is exactly what the
     * dependabot config has to name explicitly.
     */
    it('is strictly wider than the @next/* glob the dependabot ignore uses', () => {
        const notCoveredByGlob = NEXT_MONOREPO_EXACT.filter((n) => !n.startsWith('@next/'));
        expect(notCoveredByGlob).toContain('eslint-config-next');
    });
});
