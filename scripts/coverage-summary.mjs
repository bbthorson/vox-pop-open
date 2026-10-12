#!/usr/bin/env node
/**
 * Per-workspace line/branch coverage, as a Markdown table.
 *
 * Reads `coverage/coverage-summary.json` (the `json-summary` reporter in the
 * root vitest.config.ts) and groups its per-file entries by workspace. Prints
 * to stdout, and appends to `$GITHUB_STEP_SUMMARY` when CI sets it, so the
 * numbers sit on the run page instead of in a downloaded artifact.
 *
 * Report-only: it never fails on a low number. See the root vitest.config.ts
 * for why there are no thresholds.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const summaryPath = path.join(root, 'coverage', 'coverage-summary.json');

if (!existsSync(summaryPath)) {
    console.error(`No ${path.relative(root, summaryPath)} — run \`npx vitest run --coverage\` first.`);
    process.exit(1);
}

const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
const byWorkspace = new Map();

for (const [file, metrics] of Object.entries(summary)) {
    if (file === 'total') continue;
    const [top, name] = path.relative(root, file).split(path.sep);
    const key = `${top}/${name}`;
    const acc = byWorkspace.get(key) ?? { files: 0, lines: [0, 0], branches: [0, 0] };
    acc.files += 1;
    acc.lines[0] += metrics.lines.covered;
    acc.lines[1] += metrics.lines.total;
    acc.branches[0] += metrics.branches.covered;
    acc.branches[1] += metrics.branches.total;
    byWorkspace.set(key, acc);
}

const pct = ([covered, total]) => (total === 0 ? '—' : `${((covered / total) * 100).toFixed(1)}%`);
const rows = [...byWorkspace.entries()].sort(([a], [b]) => a.localeCompare(b));
const { lines, branches } = summary.total;

const table = [
    '### Test coverage (report-only)',
    '',
    '| Workspace | Files | Lines | Branches |',
    '|---|---:|---:|---:|',
    ...rows.map(([ws, m]) => `| \`${ws}\` | ${m.files} | ${pct(m.lines)} | ${pct(m.branches)} |`),
    `| **Total** | | **${lines.pct}%** | **${branches.pct}%** |`,
    '',
].join('\n');

console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
