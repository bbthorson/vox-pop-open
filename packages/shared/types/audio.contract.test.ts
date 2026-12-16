import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import * as antiphonyAudio from '@antiphony/shared/types/audio';
import * as antiphonyBlob from '@antiphony/shared/types/blob';
import * as antiphonyDeletion from '@antiphony/shared/types/deletion';
import * as antiphonyRemotePosts from '@antiphony/shared/types/remote-posts';
import * as antiphonyStats from '@antiphony/shared/types/stats';
import * as antiphonyProcessingHealth from '@antiphony/shared/types/processing-health';
import * as antiphonySpaces from '@antiphony/shared/types/spaces';
import * as antiphonyWebhooks from '@antiphony/shared/types/webhooks';
import * as antiphonyNsid from '@antiphony/shared/nsid';
import * as localAudio from './audio';
import * as localBlob from './blob';
import * as localDeletion from './deletion';
import * as localRemotePosts from './remote-posts';
import * as localStats from './stats';
import * as localProcessingHealth from './processing-health';
import * as localSpaces from './spaces';
import * as localWebhooks from './webhooks';
import * as localNsid from '../nsid';

/**
 * The guardrail that keeps the fork dead.
 *
 * `packages/shared/types/audio.ts` and `types/blob.ts` were hand-maintained
 * copies of modules published in `@antiphony/shared`. Nobody decided to fork
 * the protocol — a copy was made once, and there was never a reason to delete
 * it, so it drifted for months and produced two documented defects plus two
 * more hand-written copies of the post view downstream.
 *
 * A failing test is the reason. These assert the three properties that make a
 * re-export a re-export: it declares no schemas of its own beyond a named
 * allowance, nothing else in the tree redefines a `dev.antiphony.*` lexicon
 * shape, and every symbol upstream publishes is reachable from here.
 *
 * Written in the idiom of `types/features.test.ts` — read the tree, assert
 * against it — including its root-walk, and for the same reason: this package
 * typechecks under `module: commonjs`, where `import.meta` is a compile error,
 * even though vitest runs the file as ESM.
 */

const REPO_ROOT = (() => {
    let dir = process.cwd();
    for (;;) {
        if (existsSync(resolve(dir, 'docs/features.yaml'))) return dir;
        const parent = dirname(dir);
        if (parent === dir) throw new Error('could not locate repo root from ' + process.cwd());
        dir = parent;
    }
})();

const read = (...parts: string[]) => readFileSync(resolve(REPO_ROOT, ...parts), 'utf8');

/**
 * The ONLY schemas `types/audio.ts` may declare rather than re-export, and why.
 *
 * Both narrow upstream's `AudioEmbedView.url` from `z.string().url()` (which is
 * `new URL()`, and so accepts `javascript:`, `data:` and `file:` — audit M7) to
 * `httpsUrl()`. Adding a third entry here is the moment a re-export starts
 * becoming a fork again, so it should take an argument, not a keystroke.
 */
const ALLOWED_LOCAL_SCHEMAS = ['AudioEmbedViewSchema', 'AudioPostViewSchema'];

/** `export const <Name>` declarations in a module's source. */
function declaredExports(source: string): string[] {
    return [...source.matchAll(/^export const (\w+)/gm)].map(([, name]) => name);
}

/**
 * The pure re-export modules: everything but `types/audio.ts`, which carries the
 * two overrides above. Each must declare nothing and source from upstream.
 */
const PURE_REEXPORTS: Array<[file: string, pkg: string]> = [
    ['types/blob.ts', '@antiphony/shared/types/blob'],
    ['types/deletion.ts', '@antiphony/shared/types/deletion'],
    ['types/remote-posts.ts', '@antiphony/shared/types/remote-posts'],
    ['types/stats.ts', '@antiphony/shared/types/stats'],
    ['types/processing-health.ts', '@antiphony/shared/types/processing-health'],
    ['types/spaces.ts', '@antiphony/shared/types/spaces'],
    ['types/webhooks.ts', '@antiphony/shared/types/webhooks'],
];

describe('the types/* modules sourced from @antiphony/shared are re-exports, not copies', () => {
    it('declares only the documented url-narrowing overrides', () => {
        expect(declaredExports(read('packages/shared/types/audio.ts'))).toEqual(ALLOWED_LOCAL_SCHEMAS);
    });

    it.each(PURE_REEXPORTS.map(([file]) => file))('declares nothing at all in %s', (file) => {
        expect(declaredExports(read('packages/shared', file))).toEqual([]);
    });

    it.each([['types/audio.ts', '@antiphony/shared/types/audio'], ...PURE_REEXPORTS])(
        'sources %s from the published contract and nowhere else',
        (file, pkg) => {
            expect(read('packages/shared', file)).toContain(`from '${pkg}'`);
        },
    );

    /**
     * **The assertion that does the work.** Both modules re-export by NAME, not
     * with `export *`. That was forced under tsup (esbuild could not resolve a
     * named import through a star re-export of an external package); tsdown's
     * Rolldown can, but the named lists stay, and so does this guard on them.
     *
     * A named list is exactly how a re-export drifts back into a fork: upstream
     * adds a schema, nobody adds the line, and the two disagree again. Since the
     * module system cannot prevent that here, this does. Adding a schema to
     * `@antiphony/shared` fails Vox Pop's CI until the list covers it.
     */
    it.each([
        ['audio', antiphonyAudio, localAudio],
        ['blob', antiphonyBlob, localBlob],
        ['deletion', antiphonyDeletion, localDeletion],
        ['remote-posts', antiphonyRemotePosts, localRemotePosts],
        ['stats', antiphonyStats, localStats],
        ['processing-health', antiphonyProcessingHealth, localProcessingHealth],
        ['spaces', antiphonySpaces, localSpaces],
        ['webhooks', antiphonyWebhooks, localWebhooks],
    ])('leaves nothing upstream publishes unreachable (%s)', (_name, upstream, local) => {
        const missing = Object.keys(upstream).filter((k) => !(k in local));
        expect(missing, `published by Antiphony but not reachable from shared: ${missing.join(', ')}`).toEqual([]);
    });

    /**
     * `nsid.ts` is NOT a re-export module: its record-type constants are Vox
     * Pop's own (they include `com.voxpop.*`). Only the XRPC method list is
     * upstream's, and that one name must keep arriving whole.
     */
    it('re-exports upstream XRPC_NSID from nsid.ts, unchanged', () => {
        expect(localNsid.XRPC_NSID).toBe(antiphonyNsid.XRPC_NSID);
    });

    /**
     * The receiver needs the verifier alongside the payload schemas, and must
     * get upstream's (WebCrypto, constant-time), never a local reimplementation.
     */
    it('carries upstream verifyWebhookSignature in types/webhooks.ts', async () => {
        const upstreamUtils = await import('@antiphony/shared/utils');
        expect(localWebhooks.verifyWebhookSignature).toBe(upstreamUtils.verifyWebhookSignature);
    });
});

/**
 * Source files that may mention a `dev.antiphony.*` `$type` literal. Everything
 * else naming one is defining a lexicon shape locally, which is the fork.
 *
 * `nsid.ts` holds the namespace constants; the two test files are this one and
 * the audio suite, which quote `$type` values in fixtures.
 */
const LEXICON_LITERAL_ALLOWLIST = [
    'packages/shared/nsid.ts',
    'packages/shared/types/audio.test.ts',
    'packages/shared/types/audio.contract.test.ts',
    'packages/bff-client/antiphony-view-adapter.test.ts',
    'apps/vox-pop-api/src/lib/antiphony-stub.ts',
];

const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.expo', 'build', '.git', 'coverage']);

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (SKIP_DIRS.has(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) sourceFiles(full, out);
        else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
}

describe('no dev.antiphony.* lexicon shape is redefined locally', () => {
    /**
     * The acceptance criterion from the adoption spec: re-adding a local
     * `AudioEmbedSchema` has to fail CI. It is caught by the `$type` literal
     * rather than by the schema's name, because a copy is just as much a fork
     * when someone renames it on the way in.
     */
    it('finds no z.literal(\'dev.antiphony.…\') outside the allowlist', () => {
        const offenders = ['apps', 'packages']
            .flatMap((top) => sourceFiles(resolve(REPO_ROOT, top)))
            .filter((f) => /z\.literal\(\s*['"]dev\.antiphony\./.test(readFileSync(f, 'utf8')))
            .map((f) => relative(REPO_ROOT, f))
            .filter((f) => !LEXICON_LITERAL_ALLOWLIST.includes(f));

        expect(
            offenders,
            `these define an Antiphony lexicon shape locally instead of using ` +
                `@antiphony/shared: ${offenders.join(', ')}`,
        ).toEqual([]);
    });
});
