/**
 * Fail when the public contract changed but its version did not.
 *
 * Compares the committed `openapi.public.json` against the copy at a base ref
 * (default `origin/master`; CI passes `FETCH_HEAD` after fetching master). If
 * the two differ, `info.version` must differ too, must be higher, and must have
 * a `## [x.y.z]` entry in `CHANGELOG.public.md`. The bump then lands in the
 * same diff as the change instead of living on a checklist. Policy:
 * `docs/api-versioning.md`.
 *
 * Passes on master itself (the base is the same commit), on any change that
 * leaves the public file alone, and when the base has no public file yet.
 * Fails, rather than passing, when the base ref cannot be read: a check that
 * silently compared nothing is the outcome worth avoiding.
 *
 *     npm run openapi:version-check -w @vox-pop/api [-- <base-ref>]
 *
 * Run it after `npm run openapi`, so the file it reads is current; CI runs it
 * right after `openapi:check`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'openapi.public.json';
const CHANGELOG = 'CHANGELOG.public.md';
const base = process.argv[2] ?? 'origin/master';

function fail(message) {
    console.error(`✗ ${message}`);
    process.exit(1);
}

function git(args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** `[major, minor, patch]`, or null for anything that is not plain semver. */
function parseSemver(v) {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
    return m ? m.slice(1).map(Number) : null;
}

function isGreater(a, b) {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}

try {
    git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
} catch {
    fail(`Cannot resolve base ref "${base}". Fetch it first (git fetch origin master).`);
}

let before;
try {
    // `./` makes the path relative to `root`, not to the repository root.
    before = git(['show', `${base}:./${FILE}`]);
} catch {
    console.log(`✓ ${FILE} does not exist at ${base}; nothing to compare.`);
    process.exit(0);
}
const after = readFileSync(resolve(root, FILE), 'utf8');

if (before === after) {
    console.log(`✓ ${FILE} is unchanged from ${base}.`);
    process.exit(0);
}

const was = JSON.parse(before).info?.version;
const now = JSON.parse(after).info?.version;

if (was === now) {
    fail(
        [
            `${FILE} differs from ${base} but info.version is still ${now}.`,
            'A diff to the public document is a public contract change. Bump',
            'PUBLIC_OPENAPI_INFO.version in src/lib/public-openapi.ts (pre-1.0:',
            'breaking or meaning-only → minor, additive or clarification → patch),',
            `run \`npm run openapi -w @vox-pop/api\`, and add a ${CHANGELOG} entry.`,
            'See docs/api-versioning.md.',
        ].join('\n  '),
    );
}

const wasV = parseSemver(was);
const nowV = parseSemver(now);
if (!nowV) fail(`info.version "${now}" is not plain semver (x.y.z).`);
if (wasV && !isGreater(nowV, wasV)) fail(`info.version went from ${was} to ${now}; it must increase.`);

const changelog = readFileSync(resolve(root, CHANGELOG), 'utf8');
if (!changelog.includes(`## [${now}]`)) {
    fail(`info.version is now ${now}, but ${CHANGELOG} has no "## [${now}]" entry.`);
}

console.log(`✓ ${FILE} changed and info.version moved ${was} → ${now}, with a changelog entry.`);
