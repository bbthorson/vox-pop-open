#!/usr/bin/env node
/**
 * Fails if a workspace has a `test` script that the root `npm test` would not run.
 *
 * The root `test` script used to be `npm run test --workspaces`, which ran
 * every workspace's suite by construction. It is now one `vitest run` over the
 * projects listed in the root `vitest.config.ts`, plus the `node --test`
 * suites named explicitly. That is faster, but it means a workspace is covered
 * only if it matches one of those — and a workspace that does not (a new app
 * with a non-vitest runner, a config named `vitest.config.js`) would drop out
 * of CI with nothing red to say so. This check is that red.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Workspaces whose suite the root `test` script runs by name rather than
// through vitest projects. Keep in step with package.json `test`.
const RUN_BY_NAME = new Set(['@vox-pop/design-tokens']);

// Must match the globs in the root vitest.config.ts.
const VITEST_CONFIGS = {
    apps: ['vitest.config.ts', 'vitest.config.mts'],
    packages: ['vitest.config.ts'],
};

const uncovered = [];
for (const [dir, configs] of Object.entries(VITEST_CONFIGS)) {
    for (const name of readdirSync(path.join(root, dir))) {
        const pkgPath = path.join(root, dir, name, 'package.json');
        if (!existsSync(pkgPath)) continue;
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (!pkg.scripts?.test) continue;
        const isProject = configs.some((c) => existsSync(path.join(root, dir, name, c)));
        if (!isProject && !RUN_BY_NAME.has(pkg.name)) {
            uncovered.push(`${dir}/${name} (${pkg.name}): test = ${JSON.stringify(pkg.scripts.test)}`);
        }
    }
}

if (uncovered.length > 0) {
    console.error('❌ These workspaces have a `test` script that root `npm test` does not run:\n');
    for (const line of uncovered) console.error(`   ${line}`);
    console.error(
        '\nGive it a vitest.config matching the root vitest.config.ts `projects` globs, ' +
            'or add it to RUN_BY_NAME here AND to the root package.json `test` script.',
    );
    process.exit(1);
}
console.log('✅ Every workspace test script is covered by root `npm test`.');
