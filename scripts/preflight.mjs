#!/usr/bin/env node
/**
 * Preflight doctor for the local dev stack (`npm run dev:stack`).
 *
 * Fails fast with actionable messages before booting emulators + core-api +
 * web, so a missing prerequisite surfaces as one clear error instead of a
 * confusing mid-boot crash. Checks, in order:
 *
 *   1. Node major version matches `.nvmrc` (hard fail). Node 25 breaks
 *      core-api's `tsx` dev entry on a `shared/errors` CJS-interop error —
 *      this is the guard against that.
 *   2. Java is on PATH (the Firebase emulators run on the JVM).
 *   3. The Firebase CLI resolves.
 *   4. The ports the stack needs are free.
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
        : 22;
    const current = parseInt(process.versions.node.split('.')[0], 10);
    if (current === wanted) {
        ok(`Node ${process.versions.node} (matches .nvmrc → ${wanted})`);
        return;
    }
    problems.push(
        `Node ${process.versions.node} — this repo requires Node ${wanted} (see .nvmrc).\n` +
        `      Node 25 crashes core-api's dev server on a 'shared/errors' ESM/CJS interop error.\n` +
        `      Fix with one of:\n` +
        `        nvm install ${wanted} && nvm use ${wanted}\n` +
        `        volta install node@${wanted}   (auto-selected via package.json "volta" pin)`
    );
}

// ─── 2. Java (emulator JVM) ─────────────────────────────────────────────────
function checkJava() {
    try {
        execSync('java -version', { stdio: 'pipe' });
        ok('Java on PATH (Firebase emulators)');
    } catch {
        problems.push(
            `Java not found on PATH — the Firebase emulators need a JVM.\n` +
            `      On macOS the Homebrew JDK is often installed but not linked. Try:\n` +
            `        export PATH="/opt/homebrew/opt/openjdk@17/bin:$PATH"\n` +
            `      (add it to your shell profile to make it permanent), or: brew install openjdk@17`
        );
    }
}

// ─── 3. Firebase CLI ────────────────────────────────────────────────────────
function checkFirebaseCli() {
    try {
        execSync('npx --no-install firebase --version', { stdio: 'pipe', cwd: repoRoot });
        ok('Firebase CLI resolves');
    } catch {
        problems.push(
            `Firebase CLI not resolvable. It is a devDependency (firebase-tools) — run \`npm install\`.`
        );
    }
}

// ─── 4. Ports ───────────────────────────────────────────────────────────────
const PORTS = [
    { port: 8080, who: 'firestore emulator' },
    { port: 9099, who: 'auth emulator' },
    { port: 9199, who: 'storage emulator' },
    { port: 4400, who: 'emulator hub' },
    { port: 8090, who: 'core-api' },
    { port: 3000, who: 'web (next dev)' },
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
    for (const { port, who } of PORTS) {
        if (await portInUse(port)) {
            anyBusy = true;
            warnings.push(`Port ${port} (${who}) is in use by PID ${pidOnPort(port)} — stop it or the stack will fail to bind.`);
        }
    }
    if (!anyBusy) ok(`Ports free: ${PORTS.map((p) => p.port).join(', ')}`);
}

// ─── Run ────────────────────────────────────────────────────────────────────
console.log('Preflight: checking local dev prerequisites…\n');
checkNode();
checkJava();
checkFirebaseCli();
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
