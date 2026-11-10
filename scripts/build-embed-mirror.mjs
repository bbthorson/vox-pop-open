#!/usr/bin/env node
/**
 * Assemble the public `bbthorson/vox-pop-embed` mirror tree from this monorepo.
 *
 *   node scripts/build-embed-mirror.mjs <outDir>
 *
 * The design is in `specs/drafts/embed-open-source-mirror.md`. This monorepo is
 * the source of truth; the mirror is regenerated from it, never edited.
 *
 * ## Allowlist, never denylist
 *
 * Only paths named in ALLOW_DIRS / ALLOW_FILES are copied, and only files git
 * tracks, so `node_modules`, `dist` and untracked scratch never leak. A new file
 * under an allowed directory is published automatically, which is why the leak
 * guard below re-checks every output file. A new *directory* has to be named
 * here on purpose.
 *
 * ## What it writes
 *
 *   - the allowed sources, at their monorepo paths, so every relative import
 *     (`../../eslint-config/base.mjs`, the `shared/*` alias, …) resolves unchanged;
 *   - `scripts/embed-mirror/template/**`, overlaid at the root;
 *   - a generated root `package.json`, whose versions are read from this repo's
 *     own manifests so the two cannot drift apart;
 *   - root `LICENSE`, `.nvmrc` and `.npmrc`, copied from this repo;
 *   - `SOURCE`, naming the monorepo commit the tree was built from.
 *
 * It does NOT write a lockfile or push anything. The sync workflow
 * (`.github/workflows/sync-embed-mirror.yml`) runs `npm install
 * --package-lock-only` in the output, builds and tests it, and only then pushes.
 *
 * Exits non-zero, writing nothing further, if the leak guard trips.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : null;

if (!outDir) {
    console.error('Usage: node scripts/build-embed-mirror.mjs <outDir>');
    process.exit(2);
}
if (outDir === repoRoot || repoRoot.startsWith(outDir + path.sep)) {
    console.error(`Refusing to write into ${outDir}: it contains the repo.`);
    process.exit(2);
}

/** Directories published whole (tracked files only, minus EXCLUDE). */
const ALLOW_DIRS = [
    'apps/embed',
    'packages/brand-ui',
    'packages/design-tokens',
    // Root configs the three reach by relative path. Copied unchanged so no
    // import needs rewriting.
    'eslint-config',
    'eslint-rules',
    'vitest-config',
    'tsconfig',
];

/**
 * Single files published from otherwise-private directories.
 *
 * `audio-limits.ts` is the recording cap apps/embed imports through its
 * `shared/*` alias. It stays in `@vox-pop/shared` (telephony and mobile use it);
 * the mirror carries this one file at the same path so the alias resolves.
 */
const ALLOW_FILES = ['packages/shared/types/audio-limits.ts'];

/** Root files copied verbatim from this repo. */
const ROOT_COPIES = ['LICENSE', '.nvmrc', '.npmrc'];

const EXCLUDE = [
    // Deployment config for embed.voxpop.audio. Public URLs, not secrets, but
    // they are this deployment's, not the code's. `.env.example` documents both.
    /(^|\/)\.env(?!\.example$)[^/]*$/,
    /(^|\/)[^/]*\.local$/,
    // The eslint-rules tests run in the monorepo's `test:eslint-rules`; the
    // mirror has no runner for them.
    /^eslint-rules\/.*\.test\.mjs$/,
    // Checks the tokens against the private `specs/design-system.md`, so it
    // cannot run in the mirror. Its `test:spec` script is dropped below.
    /^packages\/design-tokens\/spec-header\.test\.mjs$/,
    // Checks the embed's schemas against `apps/vox-pop-api/openapi.json`, the
    // BFF's full (private) API document, which the mirror does not carry. The
    // monorepo's own `npm run test` keeps running it.
    /^apps\/embed\/src\/lib\/api\.contract\.test\.ts$/,
];

const TEMPLATE_DIR = path.join(repoRoot, 'scripts/embed-mirror/template');

// An unrelated organisation's name that must never ship in the mirror. Built
// from fragments so this file does not itself contain the string it rejects.
const UNRELATED_ORG = new RegExp(['htd', 'health'].join(''), 'i');

/**
 * Content patterns that fail the build. Cheap and specific; the workflow also
 * runs gitleaks over the tree. A false positive is fixed by changing the
 * source, never by weakening this list.
 */
const LEAK_PATTERNS = [
    [/\baccount_id\b/, 'a Cloudflare account_id'],
    [/CLOUDFLARE_(API_TOKEN|ACCOUNT_ID)/, 'a Cloudflare credential name'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\bsk_live_[0-9A-Za-z]+/, 'a live Stripe key'],
    [/\bAIza[0-9A-Za-z_-]{30,}/, 'a Google API key'],
    [/\bgh[pousr]_[0-9A-Za-z]{30,}/, 'a GitHub token'],
    [/\bxox[abpr]-[0-9A-Za-z-]+/, 'a Slack token'],
    [UNRELATED_ORG, 'a non-Vox Pop organisation name'],
];

function git(...args) {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
}

function trackedFiles(dir) {
    return git('ls-files', '-z', '--', dir).split('\0').filter(Boolean);
}

function copyFile(rel, from = path.join(repoRoot, rel)) {
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(from, dest);
}

function walk(dir, base = dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full, base));
        else out.push(path.relative(base, full).split(path.sep).join('/'));
    }
    return out;
}

function readJson(rel) {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
}

/**
 * The mirror's root manifest, generated rather than templated.
 *
 * Its devDependencies are the packages the copied ROOT configs import
 * (`eslint-config/base.mjs`, `vitest-config/*`), which in the monorepo are root
 * devDependencies too, for the hoisting reasons recorded on the root
 * `package.json`. Each version is read from the monorepo root, falling back to
 * the embed's own manifest, so a bump here is a bump there.
 */
function rootManifest() {
    const root = readJson('package.json');
    const embed = readJson('apps/embed/package.json');
    const ROOT_CONFIG_DEPS = [
        '@eslint/js',
        '@testing-library/jest-dom',
        '@testing-library/react',
        '@vitejs/plugin-react',
        '@vitest/eslint-plugin',
        'eslint',
        'typescript',
        'typescript-eslint',
        'vite',
        'vitest',
    ];
    const devDependencies = {};
    for (const name of ROOT_CONFIG_DEPS) {
        const version = root.devDependencies?.[name] ?? embed.devDependencies?.[name];
        if (!version) throw new Error(`No version for ${name} in the root or apps/embed manifest`);
        devDependencies[name] = version;
    }
    return {
        name: 'vox-pop-embed',
        version: '0.0.0',
        private: true,
        description:
            'The Vox Pop embed widget: a drop-in voice-reply recorder for any website. One-way mirror of the Vox Pop monorepo.',
        license: 'MIT',
        repository: { type: 'git', url: 'git+https://github.com/bbthorson/vox-pop-embed.git' },
        workspaces: ['apps/embed', 'packages/brand-ui', 'packages/design-tokens'],
        packageManager: root.packageManager,
        engines: root.engines,
        scripts: {
            'build:packages:embed': root.scripts['build:packages:embed'],
            build: 'npm run build:packages:embed && npm run build -w @vox-pop/embed',
            dev: 'npm run build:packages:embed && npm run dev -w @vox-pop/embed',
            typecheck: 'npm run build:packages:embed && npm run typecheck --workspaces',
            lint: 'npm run lint --workspaces',
            test: 'npm run build:packages:embed && npm run test --workspaces',
        },
        devDependencies,
    };
}

// ── Assemble ────────────────────────────────────────────────────────────────

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const published = new Set();

for (const dir of ALLOW_DIRS) {
    const files = trackedFiles(dir);
    if (files.length === 0) throw new Error(`${dir} has no tracked files`);
    for (const rel of files) {
        if (EXCLUDE.some((re) => re.test(rel))) continue;
        copyFile(rel);
        published.add(rel);
    }
}
for (const rel of ALLOW_FILES) {
    if (trackedFiles(rel).length !== 1) throw new Error(`${rel} is not a tracked file`);
    copyFile(rel);
    published.add(rel);
}
for (const rel of ROOT_COPIES) {
    copyFile(rel);
    published.add(rel);
}
for (const rel of walk(TEMPLATE_DIR)) {
    copyFile(rel, path.join(TEMPLATE_DIR, rel));
    published.add(rel);
}

fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(rootManifest(), null, 2) + '\n');

// design-tokens' `test:spec` runs the spec-header test excluded above; without
// the file it can only fail, so the published manifest does not offer it.
{
    const tokensManifest = path.join(outDir, 'packages/design-tokens/package.json');
    const manifest = JSON.parse(fs.readFileSync(tokensManifest, 'utf8'));
    delete manifest.scripts['test:spec'];
    fs.writeFileSync(tokensManifest, JSON.stringify(manifest, null, 2) + '\n');
}
published.add('package.json');

const sha = git('rev-parse', 'HEAD').trim();
fs.writeFileSync(
    path.join(outDir, 'SOURCE'),
    `Generated from the private Vox Pop monorepo at commit ${sha}.\n` +
        'Do not edit this repository directly: changes are made upstream and synced here.\n',
);
published.add('SOURCE');

// ── Leak guard ──────────────────────────────────────────────────────────────

const problems = [];
const allowedRoots = [
    ...ALLOW_DIRS.map((d) => d + '/'),
    ...ALLOW_FILES,
    ...ROOT_COPIES,
    ...walk(TEMPLATE_DIR),
    'package.json',
    'SOURCE',
];

for (const rel of walk(outDir)) {
    if (!published.has(rel) || !allowedRoots.some((a) => (a.endsWith('/') ? rel.startsWith(a) : rel === a))) {
        problems.push(`${rel}: not on the allowlist`);
        continue;
    }
    if (EXCLUDE.slice(0, 2).some((re) => re.test(rel))) {
        problems.push(`${rel}: env or local file`);
        continue;
    }
    const buf = fs.readFileSync(path.join(outDir, rel));
    if (buf.includes(0)) continue; // binary (icons, fonts) — gitleaks covers these
    const text = buf.toString('utf8');
    for (const [re, what] of LEAK_PATTERNS) {
        const m = text.match(re);
        if (m) {
            const line = text.slice(0, m.index).split('\n').length;
            problems.push(`${rel}:${line}: looks like ${what}`);
        }
    }
}

if (problems.length) {
    console.error(`Leak guard failed — ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
    process.exit(1);
}

console.log(`Wrote ${published.size} files to ${outDir} (from ${sha.slice(0, 12)}).`);
