import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isPgliteConnectionString, pgliteDataDir } from './pglite-driver.js';

/**
 * The local-development Postgres driver.
 *
 * Its *behaviour* is covered wherever it is used — every Postgres adapter suite
 * runs on PGlite, and the dev stack runs the real migrations through it. What is
 * covered here is the part nothing else can see: the two small pure functions,
 * and the property that keeps a 21MB devDependency out of the Worker bundle.
 */

describe('connection string parsing', () => {
    it('recognises the pglite scheme', () => {
        expect(isPgliteConnectionString('pglite://./.pglite/dev')).toBe(true);
        expect(isPgliteConnectionString('postgresql://u:p@host/db')).toBe(false);
        expect(isPgliteConnectionString(undefined)).toBe(false);
    });

    it('takes the data directory from the path', () => {
        expect(pgliteDataDir('pglite://./.pglite/dev')).toBe('./.pglite/dev');
        expect(pgliteDataDir('pglite:///tmp/db')).toBe('/tmp/db');
    });

    it('treats an empty path as in-memory', () => {
        // `pglite://` with nothing after it is what the adapter suites want:
        // a fresh database per process, never touching the filesystem.
        expect(pgliteDataDir('pglite://')).toBeUndefined();
    });
});

describe('the PGlite import must stay unresolvable to bundlers', () => {
    const source = readFileSync(fileURLToPath(new URL('./pglite-driver.ts', import.meta.url)), 'utf8');

    it('imports the package through a variable, never a literal', () => {
        // This is the whole reason `@electric-sql/pglite` — 21MB, a devDependency,
        // and useless on workerd — is not in the Worker bundle. esbuild and
        // wrangler resolve *literal* dynamic imports and inline the target; they
        // cannot resolve a computed one, so it survives as a runtime import in a
        // branch production never takes.
        //
        // Rewriting it to `await import('@electric-sql/pglite')` looks like a
        // harmless tidy-up and is not: it would inline the package, blow the
        // Workers size limit, and fail the deploy — with nothing at the call
        // site to explain why. CI's bundle-size ceiling catches the symptom;
        // this catches the cause, at the point someone would introduce it.
        expect(source).toMatch(/const specifier = '@electric-sql\/pglite';/);
        expect(source).toMatch(/await import\(specifier\)/);
        expect(source).not.toMatch(/import\(\s*['"]@electric-sql\/pglite['"]\s*\)/);
    });

    it('reaches node:fs the same way, for the same reason', () => {
        // `mkdirSync` is only needed on the pglite path. A module-scope
        // `import { mkdirSync } from 'node:fs'` would be harmless on workerd
        // under nodejs_compat, but it would also be a Node dependency in a file
        // that is meant to be unreachable there — so it stays inside the branch.
        expect(source).toMatch(/await import\('node:fs'\)/);
        expect(source).not.toMatch(/^import .*from 'node:fs'/m);
    });
});
