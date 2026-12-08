#!/usr/bin/env node
/**
 * Run a package script (`lint`, `typecheck`, …) across every workspace that
 * defines it, with bounded concurrency.
 *
 * `npm run <script> --workspaces` executes one workspace at a time, leaving
 * multi-core machines (and 2-vCPU CI runners) idle between processes. This runs
 * up to `--concurrency=N` workspaces in parallel (default 2–4 based on
 * `os.availableParallelism()`), buffers each workspace's output so logs never
 * interleave, and reports every failure before exiting non-zero.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
let scriptName = null;
let concurrency = Math.max(2, Math.min(4, os.availableParallelism()));

for (const arg of args) {
    if (arg.startsWith('--concurrency=')) {
        const parsed = Number.parseInt(arg.slice('--concurrency='.length), 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
            console.error(`Invalid --concurrency value: ${arg}`);
            process.exit(2);
        }
        concurrency = parsed;
    } else if (!arg.startsWith('-')) {
        scriptName = arg;
    } else {
        console.error(`Unknown option: ${arg}`);
        process.exit(2);
    }
}

if (!scriptName) {
    console.error('Usage: node scripts/run-workspaces.mjs <script> [--concurrency=N]');
    process.exit(2);
}

const rootPkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const workspaceGlobs = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : [];

const targets = [];
for (const pattern of workspaceGlobs) {
    const clean = pattern.replace(/\/\*$/, '');
    const parentDir = path.join(root, clean);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgPath = path.join(parentDir, entry.name, 'package.json');
        if (!existsSync(pkgPath)) continue;
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (pkg.scripts && typeof pkg.scripts[scriptName] === 'string') {
            targets.push({ name: pkg.name, dir: path.join(clean, entry.name) });
        }
    }
}

targets.sort((a, b) => a.name.localeCompare(b.name));

if (targets.length === 0) {
    console.log(`No workspaces define script "${scriptName}".`);
    process.exit(0);
}

function runWorkspace(target) {
    return new Promise((resolve) => {
        const start = performance.now();
        const child = spawn('npm', ['run', scriptName, '-w', target.name], {
            cwd: root,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const chunks = [];
        child.stdout.on('data', (chunk) => chunks.push({ stream: 'stdout', chunk }));
        child.stderr.on('data', (chunk) => chunks.push({ stream: 'stderr', chunk }));
        child.on('error', (err) => {
            const elapsed = ((performance.now() - start) / 1000).toFixed(1);
            resolve({ target, code: 1, elapsed, chunks, error: err });
        });
        child.on('close', (code) => {
            const elapsed = ((performance.now() - start) / 1000).toFixed(1);
            resolve({ target, code: code ?? 1, elapsed, chunks, error: null });
        });
    });
}

let nextIndex = 0;
let failures = 0;

async function worker() {
    while (nextIndex < targets.length) {
        const target = targets[nextIndex++];
        const result = await runWorkspace(target);
        const ok = result.code === 0;
        if (!ok) failures++;
        const mark = ok ? '✓' : '✗';
        const status = ok ? `${result.elapsed}s` : `exit ${result.code}, ${result.elapsed}s`;
        console.log(`${mark} ${result.target.name} (${status})`);
        for (const { stream, chunk } of result.chunks) {
            process[stream].write(chunk);
        }
        if (result.error) {
            console.error(result.error);
        }
    }
}

const workerCount = Math.min(concurrency, targets.length);
await Promise.all(Array.from({ length: workerCount }, () => worker()));

if (failures > 0) {
    console.error(`\n${failures} workspace(s) failed "${scriptName}".`);
    process.exit(1);
}
