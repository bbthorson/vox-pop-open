import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The embed widget calls only what the public API promises.
 *
 * `apps/embed` is to be open-sourced, and with it `packages/brand-ui`, which
 * renders the embed's record button. Their source must then document nothing
 * that `openapi.public.json` does not: every `/api/v1/...` path they name has
 * to be a public, versioned operation (`docs/api-versioning.md`).
 *
 * ── How ─────────────────────────────────────────────────────────────
 * A static scan of the source text, comments included, since a comment naming
 * an internal route documents it just as well as a call does. Every
 * `/api/v1/...` occurrence is normalised (`${…}`, `:param` and `{param}` all
 * become `{}`) and must match a path in the committed public document. Method
 * is not checked: path is what a reader of the source learns, and every public
 * path here has exactly one method.
 *
 * Reads the files from disk rather than importing them, so this workspace
 * gains no dependency on `@vox-pop/embed` or `@vox-pop/brand-ui` and no
 * import cycle. Lives here, not in apps/embed, because the public document is
 * this workspace's artifact and the embed's mirror will not carry it.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

/** The published source trees. Tests and test helpers are not shipped API callers. */
const SCANNED_DIRS = ['apps/embed/src', 'apps/embed/public', 'packages/brand-ui/src'];
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|html)$/;
const NOT_SHIPPED = /(\.test\.|\/test\/|__tests__)/;

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
        else if (SOURCE_FILE.test(name) && !NOT_SHIPPED.test(path)) out.push(path);
    }
    return out;
}

/** `/api/v1/prompts/${encodeURIComponent(id)}`, `/api/v1/prompts/:postId` and `/api/v1/prompts/{postId}` → `/api/v1/prompts/{}`. */
function normalisePath(path: string): string {
    return path
        .replace(/\$\{[^}]*\}/g, '{}')
        .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, '{}')
        .replace(/\{[^}]*\}/g, '{}')
        .replace(/\/+$/, '');
}

/** Every `/api/v1/...` path named in `text`, normalised. */
function apiPathsIn(text: string): string[] {
    // `${...}` first, so the brace-and-paren contents of a template
    // interpolation cannot end the match early.
    const flattened = text.replace(/\$\{[^}]*\}/g, '{}');
    return [...flattened.matchAll(/\/api\/v1\/[A-Za-z0-9_\-/{}:.]*/g)].map((m) =>
        normalisePath(m[0].replace(/[.:]+$/, '')),
    );
}

const publicSpec = JSON.parse(readFileSync(resolve(here, '../openapi.public.json'), 'utf8')) as {
    paths: Record<string, unknown>;
};
const publicPaths = new Set(Object.keys(publicSpec.paths).map(normalisePath));

const found = SCANNED_DIRS.flatMap((dir) =>
    sourceFiles(resolve(repoRoot, dir)).flatMap((file) =>
        apiPathsIn(readFileSync(file, 'utf8')).map((path) => ({ file: relative(repoRoot, file), path })),
    ),
);

describe('embed public surface', () => {
    it('normalises every param spelling the same way', () => {
        expect(apiPathsIn('fetch(`${base}/api/v1/prompts/${encodeURIComponent(promptId)}`)')).toEqual([
            '/api/v1/prompts/{}',
        ]);
        expect(apiPathsIn('see `GET /api/v1/users/:handle`.')).toEqual(['/api/v1/users/{}']);
        expect(apiPathsIn("'/api/v1/media/{token}'")).toEqual(['/api/v1/media/{}']);
    });

    /**
     * Guards the scan itself: a glob or regex that silently matched nothing
     * would pass the real assertion below vacuously.
     */
    it('finds the calls the embed is known to make', () => {
        const paths = new Set(found.map((f) => f.path));
        expect(paths).toContain('/api/v1/prompts/{}');
        expect(paths).toContain('/api/v1/users/{}');
        expect(paths).toContain('/api/v1/audio/upload-pending');
    });

    it('names no BFF path that is missing from openapi.public.json', () => {
        const unpublished = found.filter((f) => !publicPaths.has(f.path)).map((f) => `${f.file}: ${f.path}`);
        expect(unpublished).toEqual([]);
    });
});
