#!/usr/bin/env node
/**
 * Preflight doctor for the local dev stack (`npm run dev:stack`).
 *
 * Fails fast with actionable messages before booting the BFF + web, so a
 * missing prerequisite surfaces as one clear error instead of a confusing
 * mid-boot crash. Checks, in order:
 *
 *   1. Node major version matches `.nvmrc` (hard fail). Node 25 breaks
 *      the BFF's `tsx` dev entry on a `shared/errors` CJS-interop error —
 *      this is the guard against that.
 *   2. The ports the stack needs are free.
 *
 * ## What this used to check, and why it no longer does
 *
 * A JDK 21+ on PATH, and a resolvable Firebase CLI. **The local stack no longer
 * runs the Firebase emulators at all**: the BFF's datastore is Postgres, and
 * `dev:stack` points `DATABASE_URL` at an in-process PGlite database rather
 * than at Firestore (`apps/vox-pop-api/src/lib/pglite-driver.ts`). There is no
 * JVM in the picture any more, and requiring one would fail a machine that is
 * in fact perfectly able to run the stack.
 *
 * That is the single largest reduction in this project's setup cost: a
 * contributor now needs Node and nothing else.
 *
 * Read-only and side-effect-free — safe to run anytime (`npm run doctor`).
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const warnings = [];

const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const ok = (label) => console.log(`${green('✓')} ${label}`);

// ─── 1. Node version ────────────────────────────────────────────────────────
function checkNode() {
    const nvmrcPath = join(repoRoot, '.nvmrc');
    const wanted = existsSync(nvmrcPath)
        ? parseInt(readFileSync(nvmrcPath, 'utf8').trim().replace(/^v/, ''), 10)
        : 26;
    const current = parseInt(process.versions.node.split('.')[0], 10);
    if (current === wanted) {
        ok(`Node ${process.versions.node} (matches .nvmrc → ${wanted})`);
        return;
    }
    problems.push(
        `Node ${process.versions.node} — this repo requires Node ${wanted} (see .nvmrc).\n` +
        `      Node 25 crashes the BFF's dev server on a 'shared/errors' ESM/CJS interop error.\n` +
        `      Fix with one of:\n` +
        `        nvm install ${wanted} && nvm use ${wanted}\n` +
        `        volta install node@${wanted}   (auto-selected via package.json "volta" pin)`
    );
}

// ─── 2. Ports ───────────────────────────────────────────────────────────────
// The emulator ports (8080 firestore, 9099 auth, 9199 storage, 4400 hub) are
// gone with the emulators themselves. 8091 stays: it was chosen to avoid
// colliding with the Firestore emulator on 8080, and moving it now would be
// churn for every committed dev config that names it.
const PORTS = [
    { port: 8091, who: 'BFF (vox-pop-api)' },
    { port: 8092, who: 'telephony (apps/telephony)' },
    { port: 3000, who: 'web (next dev)' },
    {
        port: 3002,
        who: 'public (astro dev)',
        // apps/public is Astro, not Next — and astro 7 can leave a DETACHED dev
        // server holding this port that no `Ctrl-C` ever reached, because it
        // auto-daemonizes when it detects an agentic coding environment. The
        // repo pins `ASTRO_DEV_BACKGROUND=1` in apps/public's `dev` script to
        // keep it in the foreground (see the `//dev` note in that package.json),
        // so a fresh stack no longer produces one — but a daemon started before
        // that fix, or by a bare `astro dev`, survives and shows up here as a
        // busy port whose PID belongs to nothing you started.
        hint: 'If that PID is a stray astro daemon: npm exec -w @vox-pop/public -- astro dev stop',
    },
];

function portInUse(port) {
    return new Promise((resolve) => {
        const socket = createConnection({ port, host: '127.0.0.1' });
        socket.setTimeout(500);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.once('error', () => resolve(false));
    });
}

function pidOnPort(port) {
    try {
        return execSync(`lsof -tiTCP:${port} -sTCP:LISTEN`, { stdio: 'pipe' })
            .toString().trim().split('\n')[0] || '?';
    } catch {
        return '?';
    }
}

async function checkPorts() {
    let anyBusy = false;
    for (const { port, who, hint } of PORTS) {
        if (await portInUse(port)) {
            anyBusy = true;
            warnings.push(
                `Port ${port} (${who}) is in use by PID ${pidOnPort(port)} — stop it or the stack will fail to bind.` +
                (hint ? `\n      ${hint}` : '')
            );
        }
    }
    if (!anyBusy) ok(`Ports free: ${PORTS.map((p) => p.port).join(', ')}`);
}

// ─── Run ────────────────────────────────────────────────────────────────────
console.log('Preflight: checking local dev prerequisites…\n');
checkNode();
await checkPorts();

if (warnings.length) {
    console.log('\n' + warnings.map((w) => `${yellow('⚠')}  ${w}`).join('\n'));
}
if (problems.length) {
    console.log('\n' + problems.map((p) => `${red('✗')}  ${p}`).join('\n'));
    console.log(`\n${red('Preflight failed.')} Resolve the above and re-run \`npm run doctor\`.`);
    process.exit(1);
}
console.log(`\n${green('Preflight passed.')} You're good to run \`npm run dev:stack\`.`);
