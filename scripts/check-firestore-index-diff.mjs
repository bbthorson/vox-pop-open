#!/usr/bin/env node
/**
 * Pre-deploy guard for `firebase deploy --only firestore:indexes`.
 *
 * ## Why this exists
 *
 * That deploy is not additive. The Firebase CLI reconciles the project against
 * `firestore.indexes.json`, so anything live in the project but MISSING from
 * the file gets deleted — and dropping a composite index that a query depends
 * on breaks that query in production immediately, with no build step or test
 * to catch it first. The file drifts easily because, until this landed, no
 * workflow deployed it at all: indexes were created by hand (or by following a
 * console "create index" link) and never written back.
 *
 * So the rule this enforces is one-directional: **creating is fine, deleting is
 * not.** A deploy that only adds indexes or flips a TTL on is safe to run
 * unattended. A deploy that would remove something is a drift signal — the file
 * is behind the project — and needs a human to decide whether the index is
 * genuinely dead or was simply never committed.
 *
 * ## The `__name__` trap
 *
 * Firestore appends an implicit trailing `__name__` field to every composite
 * index and returns it in the API response, but you do not write it in
 * `firestore.indexes.json`. A naive comparison therefore reports every single
 * composite index as both "would delete" and "would create" — which is exactly
 * how you'd talk yourself into ignoring this check. Normalizing it away is what
 * makes the output trustworthy.
 *
 * Usage:
 *   node scripts/check-firestore-index-diff.mjs --project vox-pop-simple
 *
 * Exit codes: 0 = safe (additive or no-op), 1 = would delete / failed to check.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const projectIdx = process.argv.indexOf('--project');
const PROJECT = projectIdx !== -1 ? process.argv[projectIdx + 1] : process.env.FIREBASE_PROJECT_ID;
const FILE = 'firestore.indexes.json';

if (!PROJECT) {
    console.error('Usage: node scripts/check-firestore-index-diff.mjs --project <project-id>');
    process.exit(1);
}

/**
 * Composite index identity, with the implicit trailing `__name__` stripped.
 * `queryScope` defaults to COLLECTION because the file omits it in that case
 * while the API always returns it.
 */
function indexKey(index) {
    const fields = (index.fields ?? [])
        .filter((f) => f.fieldPath !== '__name__')
        .map((f) => `${f.fieldPath}:${f.order ?? f.arrayConfig}`)
        .join(',');
    return `${index.collectionGroup}|${index.queryScope ?? 'COLLECTION'}|${fields}`;
}

/** Field overrides are keyed by the field they override; TTL is compared separately. */
function fieldKey(override) {
    return `${override.collectionGroup}|${override.fieldPath}`;
}

let deployed;
try {
    // BOTH streams are captured, not inherited. The CLI writes the config as
    // JSON to stdout, but it also writes its *errors* there — so an inherited
    // stderr showed nothing and the real reason for a failure was lost, leaving
    // only this script's generic "could not read". Capture both and echo them.
    const raw = execFileSync('firebase', ['firestore:indexes', '--project', PROJECT], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 32 * 1024 * 1024,
    });
    // The CLI can prefix the payload with human-readable warnings, which would
    // make a whole-string JSON.parse fail on otherwise good output. Take the
    // outermost braces rather than trusting the first byte.
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end <= start) {
        throw new Error(`no JSON object in CLI output:\n${raw.trim() || '(empty)'}`);
    }
    deployed = JSON.parse(raw.slice(start, end + 1));
} catch (error) {
    // Fail CLOSED. Not being able to read the live state is not evidence that
    // deleting nothing is safe — it is the one case where we know least.
    console.error(`\n✖ Could not read deployed indexes for ${PROJECT}: ${error.message}`);
    for (const [label, stream] of [['stdout', error.stdout], ['stderr', error.stderr]]) {
        const text = typeof stream === 'string' ? stream.trim() : '';
        if (text) console.error(`\n--- firebase ${label} ---\n${text}`);
    }
    console.error('\n  Refusing to deploy without a diff. The deploying identity needs');
    console.error('  roles/datastore.indexAdmin (for datastore.indexes.list) AND enough');
    console.error('  Firebase project access for the CLI to resolve --project.');
    process.exit(1);
}

const local = JSON.parse(readFileSync(FILE, 'utf8'));

const deployedIndexes = new Map((deployed.indexes ?? []).map((i) => [indexKey(i), i]));
const localIndexes = new Map((local.indexes ?? []).map((i) => [indexKey(i), i]));
const deployedFields = new Map((deployed.fieldOverrides ?? []).map((f) => [fieldKey(f), f]));
const localFields = new Map((local.fieldOverrides ?? []).map((f) => [fieldKey(f), f]));

const deletions = [];
const additions = [];
const ttlChanges = [];

for (const key of deployedIndexes.keys()) {
    if (!localIndexes.has(key)) deletions.push(`composite index  ${key}`);
}
for (const key of localIndexes.keys()) {
    if (!deployedIndexes.has(key)) additions.push(`composite index  ${key}`);
}
for (const key of deployedFields.keys()) {
    if (!localFields.has(key)) deletions.push(`field override   ${key}`);
}
for (const [key, override] of localFields) {
    if (!deployedFields.has(key)) {
        additions.push(`field override   ${key} (ttl=${override.ttl === true})`);
        continue;
    }
    const before = deployedFields.get(key).ttl === true;
    const after = override.ttl === true;
    // A TTL flipped OFF stops reclaiming documents; that is a behaviour change
    // worth seeing in the log, but it deletes nothing, so it does not block.
    if (before !== after) ttlChanges.push(`field override   ${key}: ttl ${before} -> ${after}`);
}

console.log(`Firestore index diff for ${PROJECT} (against ${FILE})`);
console.log(`  live: ${deployedIndexes.size} composite, ${deployedFields.size} field overrides`);
console.log(`  file: ${localIndexes.size} composite, ${localFields.size} field overrides`);

for (const line of additions) console.log(`  + CREATE  ${line}`);
for (const line of ttlChanges) console.log(`  ~ CHANGE  ${line}`);
for (const line of deletions) console.log(`  - DELETE  ${line}`);

if (deletions.length > 0) {
    console.error(`\n✖ Refusing to deploy: ${deletions.length} item(s) would be DELETED.`);
    console.error('  These exist in the project but not in firestore.indexes.json, which');
    console.error('  almost always means the file is behind — an index was created out of');
    console.error('  band and never committed. Deploying would drop it and break whatever');
    console.error('  query needs it.');
    console.error('\n  Add them to the file (`firebase firestore:indexes --project');
    console.error(`  ${PROJECT}` + '` prints the live config), or delete them deliberately');
    console.error('  by hand if they really are dead.');
    process.exit(1);
}

if (additions.length === 0 && ttlChanges.length === 0) {
    console.log('\n✔ No changes — deployed config already matches the file.');
} else {
    console.log('\n✔ Additive only; safe to deploy.');
}
