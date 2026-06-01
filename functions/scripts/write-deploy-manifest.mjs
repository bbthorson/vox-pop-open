#!/usr/bin/env node
/**
 * Writes a deployment manifest to Firestore after `firebase deploy --only functions`.
 * Invoked automatically by `npm run deploy` in functions/ — not intended to be run directly.
 *
 * Reads the current git HEAD SHA and writes to `_deployments/functions` using
 * Application Default Credentials (ADC). Requires `gcloud auth login` or a
 * service account in the environment — the same credential you use for `firebase deploy`.
 *
 * The manifest enables drift detection: compare `_deployments/functions.sha` against
 * the current master SHA to know if a deploy is pending.
 */

import { execSync } from 'node:child_process';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const PROJECT_ID = 'vox-pop-simple';

function run(cmd) {
    return execSync(cmd, { encoding: 'utf8' }).trim();
}

let sha, deployedBy;
try {
    sha = run('git rev-parse HEAD');
    deployedBy = run('git config user.email');
} catch (err) {
    console.error('✗ Could not read git context:', err.message);
    process.exit(1);
}

const shortSha = sha.slice(0, 7);

const app = initializeApp({ projectId: PROJECT_ID });
const db = getFirestore(app);

try {
    await db.collection('_deployments').doc('functions').set({
        sha,
        shortSha,
        surface: 'functions',
        deployedAt: FieldValue.serverTimestamp(),
        deployedBy,
    });
    console.log(`✓ Deploy manifest written: functions@${shortSha} by ${deployedBy}`);
} catch (err) {
    // Warn but don't fail — deploy already succeeded. Missing ADC is the most
    // likely cause; run `gcloud auth application-default login` to fix.
    console.warn(`⚠ Deploy succeeded but manifest write failed: ${err.message}`);
    console.warn('  Run `gcloud auth application-default login` if this persists.');
} finally {
    await deleteApp(app);
}
