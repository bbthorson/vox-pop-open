/**
 * Doc rot checker — two rules, both cheap, both CI-enforced.
 *
 * The motivating observation: `docs/features.yaml` is the one doc in this repo
 * that cannot rot, because `packages/shared/types/features.test.ts` asserts
 * every path it cites exists on disk. Nothing protected the rest, and it showed
 * — an August 2026 audit found CLAUDE.md pointing at
 * `apps/web/src/lib/auth/firebase-adapter.ts` (a file that never existed at
 * that path, for an adapter retired in identity phase 2), six of eight agent
 * skills targeting `apps/core-api` and `functions/` (both deleted), and
 * `specs/auth-architecture.md` — the doc CLAUDE.md names as *authoritative* —
 * describing Firebase Auth a month after Firebase left the BFF.
 *
 * `check-markdown-links.mjs` already runs in CI, but it only validates markdown
 * *links*. Every one of those errors was a path in backticks, so all of them
 * sailed through.
 *
 *   RULE 1 — backticked repo paths must exist, in docs AND in the config
 *            files agents read while editing (eslint boundary configs, the
 *            wrangler deploy configs, knip). 30% of the eslint configs is
 *            prose explaining each package's dependency-direction invariant;
 *            that prose is only worth its length while it is true, and it
 *            cites paths exactly the way the docs do.
 *   RULE 2 — `status: active` docs must have been validated recently
 *            (warn at 45 days, fail at 60 when --check-age is supplied).
 *
 * Run: `npm run lint:docs` (alongside the link checker), or directly with `--check-age`.
 */

import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const enforceAge = process.argv.includes('--check-age');

/** Files and trees to check. Archives are excluded — see WHY below. */
const ROOTS = ['docs', 'specs', '.claude/skills'];
const ROOT_FILES = ['README.md', 'CLAUDE.md'];

/**
 * Config files whose comments make claims about the tree.
 *
 * These are read *during* an edit rather than before one, which makes a wrong
 * path in them costlier than a wrong path in a spec: `packages/design-tokens`'
 * eslint config explains that the package is the floor of the dependency graph
 * and names the build order that depends on it. Only comments are scanned —
 * code is the compiler's problem, not this script's.
 */
const CONFIG_GLOBS = [
    'eslint.config.mjs',
    'wrangler.jsonc',
    'tailwind.config.ts',
    'vitest.config.ts',
];
const CONFIG_ROOT_FILES = ['knip.jsonc', 'package.json'];

/**
 * `docs/archive/` and `specs/archive/` are deliberately NOT checked.
 *
 * They are historical record. `specs/archive/decoupling-migration.md` *should*
 * still say `apps/core-api` — that is what the code was called when the
 * migration ran, and rewriting it would make the archive lie about its own
 * subject. Same reasoning the link checker already applies.
 */
const SKIP_DIRS = new Set(['archive', 'node_modules', 'dist', '.next']);

/**
 * A backticked token is treated as a repo path only if it starts with one of
 * these. Anything else in backticks — `npm run test`, `@vox-pop/shared`,
 * `frame-ancestors 'none'`, a bare filename — is prose or code, not a claim
 * about the tree, and checking it would drown the signal in false positives.
 */
const PATH_PREFIXES = [
    'apps/', 'packages/', 'docs/', 'specs/', 'scripts/',
    'infra/', 'lexicons/', 'eslint-rules/', '.github/',
];

/**
 * Words that mark a path as a tombstone rather than a live pointer.
 *
 * Deliberate references to deleted code are useful and common — CLAUDE.md's
 * "`apps/core-api` + `packages/core` were DELETED in Stream 4 E2" is exactly
 * the kind of note that stops someone looking for them. A path on a line that
 * says it is gone is not a broken reference, so it is skipped.
 *
 * Matched over a three-line window (the line plus its neighbours), not the line
 * alone: prose wraps, and CLAUDE.md's own tombstone puts the path on one line
 * and "were both deleted" on the next. A line-scoped test flags that as rot.
 *
 * This is a heuristic and it is forgiving in the right direction: it can miss a
 * stale path that happens to sit near the word "was", but it will not force
 * writers to annotate every tombstone. This is a lint, not a proof.
 */
const TOMBSTONE_RE =
    /\b(delet|remov|retir|gone|former|no longer|legacy|historical|superseded|used to|was|were|until|replaced|moved to|renamed)/i;

/** Whole-file opt-out, for a doc that is inherently about paths that do not exist yet. */
const FILE_OPT_OUT = '<!-- doc-check-ignore-file -->';

/**
 * Components that have been deleted from this repo.
 *
 * Why this needs to exist separately: a `status: design` or `status: draft` doc
 * legitimately cites paths that do not exist *yet* — `specs/future/billing-stripe.md`
 * is a design for `apps/billing/`, which is the whole point of the document. So
 * design docs are exempt from the general "must exist" rule.
 *
 * They are NOT exempt from this list. Describing something not yet built is
 * planning; describing something torn out in July as though it were still there
 * is rot, and it is how a design doc quietly becomes unimplementable.
 */
const DELETED_PATHS = [
    'apps/core-api', 'packages/core/', 'functions/', 'apps/ivr',
    'apps/marketing', 'apps/audio-rendition', 'firestore.rules', 'cors.json',
    'apps/web/src/services/', 'apps/vox-pop-api/src/adapters/outbound/firebase',
];

/** Paths that legitimately do not exist in a clean checkout. */
const UNCOMMITTED_RE = /(^|\/)(\.env|dist|out|\.next|\.open-next|node_modules)(\/|$)|public\/sw\.js$/;

/**
 * Freshness thresholds for `status: active` docs, in days.
 *
 * A warning band rather than a suppression list, deliberately. The first draft
 * of this script shipped a `STALE_BASELINE` exempting the sixteen docs pinned
 * at 2026-07-16 — which was backwards: none of them was failing yet (37 days
 * old at the time), so the list did nothing except guarantee silence at exactly
 * the moment they crossed the line. A warning band gives the same advance
 * notice without ever hiding a failure.
 */
const WARN_AGE_DAYS = 45;
const MAX_AGE_DAYS = 60;

/**
 * Known-broken path references, as `file::path` pairs.
 *
 * Same ratchet as STALE_BASELINE and the same reason: the August 2026 audit
 * that prompted this checker found 59 of these across docs nobody had budget to
 * rewrite that day. Baselining them lands CI green while keeping the list in
 * source control where it can be worked down, rather than deleting the check
 * because it was inconvenient on day one.
 *
 * Keyed by path rather than line number so the entry survives edits above it.
 * The list may only shrink — a new broken path in a baselined file still fails.
 */
const PATH_BASELINE = new Set([
    'docs/FEATURES.md::apps/marketing/',
    'docs/beta-smoke-test.md::specs/apps-public-split.md',
    'docs/decisions/client-caller-split.md::apps/core-api/src/app.ts',
    'docs/decisions/client-caller-split.md::apps/core-api/src/lib/idempotency.ts',
    'docs/feature-gates.md::apps/admin',
    'docs/local-dev.md::.github/workflows/deploy-bff.yml',
    'docs/system-api.md::apps/admin',
    'docs/tech-debt.md::apps/api-gateway/',
    'docs/tech-debt.md::apps/billing/',
    'docs/tech-debt.md::apps/marketing',
    'docs/tech-debt.md::apps/vox-pop-api/src/adapters/outbound/firebase/',
    'docs/tech-debt.md::apps/web/src/app/api/seed/route.ts',
    'docs/tech-debt.md::apps/web/src/lib/firebase/admin.ts',
    'docs/tech-debt.md::apps/web/src/lib/phone-format.ts',
    'docs/tech-debt.md::docs/apps-web-cloudflare-cutover.md',
    'docs/tech-debt.md::scripts/fix-reply-count.ts',
    'docs/url-migration.md::apps/marketing',
    'docs/url-migration.md::apps/marketing/.env.production',
    'docs/url-migration.md::apps/marketing/src/config/app.ts',
    'docs/url-migration.md::apps/public/public/.well-known/did.json',
    'docs/url-migration.md::apps/web/src/lib/atproto/publisher.ts',
    'docs/url-migration.md::packages/core/services/atproto-lexicon.ts',
    'docs/ux-audit-apps-public-2026-07.md::specs/apps-public-split.md',
    'specs/admin-dashboard.md::scripts/migrate-app-did-and-author.ts',
    'specs/admin-dashboard.md::specs/core-surface.md',
    'specs/admin-dashboard.md::specs/service-auth.md',
    'specs/auth-architecture.md::apps/web/src/lib/auth/auth-error-messages.ts',
    'specs/channels.md::apps/public/feeds/[handle]/rss',
    'specs/channels.md::apps/public/src/app/feeds/[handle]/rss/route.ts',
    'specs/channels.md::apps/vox-pop-api/src/adapters/outbound/firebase/voicemail-routing.ts',
    'specs/channels.md::packages/core',
    'specs/connector-ingestion-contract.md::specs/plan-b-connector-boundaries.md',
    'specs/design-system-public.md::apps/public/src/app/globals.css',
    'specs/design-system.md::apps/web/src/components/ui/StatusBadge.tsx',
    'specs/design-system.md::scripts/generate-icons.mjs',
    'specs/drafts/auth-passkeys.md::apps/core-api',
    'specs/drafts/auth-passkeys.md::apps/core-api/apphosting.yaml',
    'specs/drafts/auth-passkeys.md::apps/core-api/package.json',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/adapters/inbound/rest/auth-passkey.test.ts',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/adapters/inbound/rest/auth-passkey.ts',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/adapters/outbound/firebase/passkey-service.ts',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/app.ts',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/lib/app-config.ts',
    'specs/drafts/auth-passkeys.md::apps/core-api/src/middleware/rate-limit.ts',
    'specs/future/cloudflare-migration.md::apps/vox-pop-api/src/adapters/outbound/firebase/',
    'specs/future/telecom-identity.md::apps/vox-pop-api/src/adapters/outbound/firebase/user-identity-write.ts',
    'specs/future/upload-scanning.md::apps/web/src/services/storage.ts',
    'specs/plan-d-repo-split.md::apps/ivr',
    'specs/plan-d-repo-split.md::apps/marketing/eslint.config.mjs',
]);

const errors = [];
const warnings = [];
let baselinedPaths = 0;
let pathsChecked = 0;
let docsChecked = 0;
let configsChecked = 0;

/** Pull `key: value` out of a leading `---` frontmatter block. */
function frontmatter(content) {
    if (!content.startsWith('---\n')) return null;
    const end = content.indexOf('\n---', 4);
    if (end === -1) return null;
    const out = {};
    for (const line of content.slice(4, end).split('\n')) {
        const m = /^([a-z_]+):\s*(.+?)\s*$/.exec(line);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

function checkPaths(relFile, content, status) {
    // Design and draft docs describe what does not exist yet — see DELETED_PATHS.
    //
    // Directory wins over frontmatter: four of six files under `specs/drafts/`
    // carry no `status:` at all, and a draft is a draft whether or not someone
    // remembered the header.
    const designDoc =
        status === 'design' ||
        status === 'draft' ||
        relFile.startsWith('specs/drafts/') ||
        relFile.startsWith('specs/future/');

    const lines = content.split('\n');
    lines.forEach((line, i) => {
        // Tombstones are skipped wholesale: the sentence is *about* the path
        // being gone, so every path in it is intentional. Windowed, because the
        // path and the word that retires it are often on different lines.
        const window = lines.slice(Math.max(0, i - 1), i + 2).join(' ');
        if (TOMBSTONE_RE.test(window)) return;

        for (const m of line.matchAll(/`([^`\n]+)`/g)) {
            let token = m[1].trim();
            if (!PATH_PREFIXES.some((p) => token.startsWith(p))) continue;
            // Globs, placeholders and shell/prose fragments are not assertions
            // about a specific file.
            if (/[*?<>{}$\s|]/.test(token)) continue;
            // Elided paths (`apps/web/.../settings/primitives.tsx`) name a
            // region, not a file, and are a normal way to write in prose.
            if (token.includes('...')) continue;
            token = token.split('#')[0];
            // A trailing `:123` or `:41-45` is a line citation, not path.
            token = token.replace(/:\d+(-\d+)?$/, '').replace(/[.,;:)\]]+$/, '');
            if (!token) continue;
            // Build outputs and secrets are legitimately absent from a clean
            // checkout: `apps/mobile/.env` is created by the developer,
            // `apps/web/public/sw.js` is emitted by `generate-sw.js`.
            if (UNCOMMITTED_RE.test(token)) continue;

            const deleted = DELETED_PATHS.some((d) => token.startsWith(d));
            if (designDoc && !deleted) continue;

            pathsChecked++;
            if (!fs.existsSync(path.join(rootDir, token))) {
                const why = deleted ? 'references DELETED component' : 'path does not exist';
                const key = `${relFile}::${token}`;
                if (PATH_BASELINE.has(key)) {
                    baselinedPaths++;
                } else {
                    errors.push(`${relFile}:${i + 1}  ${why}: \`${token}\``);
                }
            }
        }
    });
}

function checkFreshness(relFile, content) {
    const fm = frontmatter(content);
    if (!fm || fm.status !== 'active') return;
    docsChecked++;

    if (!fm.last_validated) {
        errors.push(`${relFile}  status: active but no \`last_validated\``);
        return;
    }
    const when = new Date(fm.last_validated);
    if (Number.isNaN(when.getTime())) {
        errors.push(`${relFile}  unparseable last_validated: ${fm.last_validated}`);
        return;
    }
    const ageDays = Math.floor((Date.now() - when.getTime()) / 86_400_000);
    if (ageDays > MAX_AGE_DAYS) {
        if (enforceAge) {
            errors.push(`${relFile}  ${ageDays}d since last_validated, limit is ${MAX_AGE_DAYS}d — reread it against the code, fix what drifted, then bump the date`);
        } else {
            warnings.push(`${relFile}  ${ageDays}d since last_validated (stale: exceeds ${MAX_AGE_DAYS}d; enforced in docs.yml with --check-age)`);
        }
    } else if (ageDays > WARN_AGE_DAYS) {
        warnings.push(`${relFile}  ${ageDays}d since last_validated (fails at ${MAX_AGE_DAYS}d)`);
    }
}

/**
 * Comment lines only, for a JS/TS/JSONC config.
 *
 * Blanking code rather than dropping it keeps line numbers honest in the error
 * output. Handles `//`, `/* … *\/` and the `*` continuation lines that carry
 * most of the prose in these files.
 */
function commentLinesOnly(content) {
    let inBlock = false;
    return content.split('\n').map((line) => {
        const t = line.trim();
        if (inBlock) {
            if (t.includes('*/')) inBlock = false;
            return line;
        }
        if (t.startsWith('/*')) {
            if (!t.includes('*/')) inBlock = true;
            return line;
        }
        if (t.startsWith('//') || t.startsWith('*')) return line;
        // Keep a trailing `// …` comment, drop the code before it.
        const idx = line.indexOf('//');
        return idx >= 0 ? ' '.repeat(idx) + line.slice(idx) : '';
    }).join('\n');
}

function processConfigFile(abs) {
    const rel = path.relative(rootDir, abs);
    const content = fs.readFileSync(abs, 'utf8');
    if (content.includes(FILE_OPT_OUT)) return;
    configsChecked++;
    // No frontmatter and no freshness rule — a config has no `last_validated`,
    // and its truth is checked by the build every time it runs.
    checkPaths(rel, commentLinesOnly(content), undefined);
}

function processFile(abs) {
    const rel = path.relative(rootDir, abs);
    const content = fs.readFileSync(abs, 'utf8');
    if (content.includes(FILE_OPT_OUT)) return;
    const fm = frontmatter(content);
    checkPaths(rel, content, fm?.status);
    checkFreshness(rel, content);
}

function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            walk(path.join(dir, entry.name));
        } else if (entry.name.endsWith('.md')) {
            processFile(path.join(dir, entry.name));
        }
    }
}

console.log('🔍 Checking doc paths and freshness...');

for (const f of ROOT_FILES) {
    const abs = path.join(rootDir, f);
    if (fs.existsSync(abs)) processFile(abs);
}
for (const r of ROOTS) {
    const abs = path.join(rootDir, r);
    if (fs.existsSync(abs)) walk(abs);
}

for (const f of CONFIG_ROOT_FILES) {
    const abs = path.join(rootDir, f);
    if (fs.existsSync(abs)) processConfigFile(abs);
}
for (const dir of ['apps', 'packages']) {
    const base = path.join(rootDir, dir);
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const name of CONFIG_GLOBS) {
            const abs = path.join(base, entry.name, name);
            if (fs.existsSync(abs)) processConfigFile(abs);
        }
    }
}

for (const w of warnings) console.warn(`⚠️  ${w}`);
for (const e of errors) console.error(`❌ ${e}`);

console.log(
    `\n📊 Checked ${pathsChecked} backticked paths across ${docsChecked} active docs ` +
    `and ${configsChecked} config files.` +
    (baselinedPaths ? ` ${baselinedPaths} baselined broken path(s).` : '') +
    (warnings.length ? ` ${warnings.length} baselined stale doc(s).` : ''),
);

if (errors.length) {
    console.error(`❌ Failed: ${errors.length} problem(s).`);
    process.exit(1);
}
console.log('✅ Success: paths resolve and active docs are fresh.');
