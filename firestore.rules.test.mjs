/**
 * Behavioral tests for firestore.rules — the A2 security-audit hardening
 * (H3 user privilege-field pinning, L2 user read lockdown, L3 org-create block).
 *
 * Run against the Firestore emulator:
 *   npx firebase emulators:exec --only firestore --project demo-rules-test \
 *     'node firestore.rules.test.mjs'
 *
 * No test runner — plain assertions via @firebase/rules-unit-testing; exits
 * non-zero on the first failure so emulators:exec surfaces it to CI/local.
 */
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, collection, getDocs } from 'firebase/firestore';

const PROJECT_ID = process.env.GCLOUD_PROJECT || 'demo-rules-test';
const rules = readFileSync('firestore.rules', 'utf8');

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules, host: '127.0.0.1', port: 8080 },
});

const ALICE = 'alice_uid';
const BOB = 'bob_uid';

// Seed canonical docs with rules disabled (simulates the Admin SDK / core-api path).
await testEnv.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'users', ALICE), {
    id: ALICE, handle: 'alice', createdAt: new Date(),
    displayName: 'Alice', bio: 'hi', tier: 'free', status: 'active',
  });
  await setDoc(doc(db, 'users', BOB), {
    id: BOB, handle: 'bob', createdAt: new Date(), tier: 'free',
  });
});

const alice = testEnv.authenticatedContext(ALICE).firestore();
const aliceUsers = doc(alice, 'users', ALICE);

let failures = 0;
async function check(name, promise) {
  try {
    await promise;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

console.log('H3 — user write allowlist (only displayName/bio editable)');
// The exact audit exploit: self-assign creator_pro from the browser.
await check('blocks self-escalating tier:creator_pro (merge update)',
  assertFails(setDoc(aliceUsers, { tier: 'creator_pro' }, { merge: true })));
await check('blocks self-flipping status:deactivated',
  assertFails(setDoc(aliceUsers, { status: 'deactivated' }, { merge: true })));
await check('blocks self-granting orgMemberships',
  assertFails(setDoc(aliceUsers, { orgMemberships: { org1: 'owner' } }, { merge: true })));
// Allowlist (vs denylist) also locks down the trust/identity/PII fields.
await check('blocks self-verifying (isVerified)',
  assertFails(setDoc(aliceUsers, { isVerified: true }, { merge: true })));
await check('blocks self-assigning badges',
  assertFails(setDoc(aliceUsers, { badges: ['staff'] }, { merge: true })));
await check('blocks faking stats',
  assertFails(setDoc(aliceUsers, { stats: { followers: 9999, following: 0, prompts: 0 } }, { merge: true })));
await check('blocks self-setting email',
  assertFails(setDoc(aliceUsers, { email: 'attacker@evil.com' }, { merge: true })));
await check('blocks self-linking a bluesky identity',
  assertFails(setDoc(aliceUsers, { bluesky: { handle: 'victim.bsky.social', did: 'did:plc:victim' } }, { merge: true })));
await check('blocks changing immutable handle',
  assertFails(setDoc(aliceUsers, { handle: 'stolen' }, { merge: true })));
// Legit client write path (LoginWidget replier-info form) must still work.
await check('allows owner displayName/bio merge update',
  assertSucceeds(setDoc(aliceUsers, { displayName: 'Alice II', bio: 'updated' }, { merge: true })));
// Create paths — `isOwner` requires the doc path to equal the caller's uid, so
// each create test uses a fresh signed-in context creating its OWN (unseeded) doc.
function newUserDoc(uid) {
  return doc(testEnv.authenticatedContext(uid).firestore(), 'users', uid);
}
await check('allows legit user creation (no privileged fields)',
  assertSucceeds(setDoc(newUserDoc('carol_uid'),
    { id: 'carol_uid', handle: '', createdAt: new Date() })));
await check('blocks creating a user doc with a privileged field',
  assertFails(setDoc(newUserDoc('dave_uid'),
    { id: 'dave_uid', handle: '', createdAt: new Date(), tier: 'creator_pro' })));
await check('blocks creating a user doc with phoneNumber (PII)',
  assertFails(setDoc(newUserDoc('erin_uid'),
    { id: 'erin_uid', handle: '', createdAt: new Date(), phoneNumber: '+15551234567' })));

console.log('L2 — user read lockdown');
await check('owner can get own doc', assertSucceeds(getDoc(aliceUsers)));
await check('blocks reading another user\'s doc', assertFails(getDoc(doc(alice, 'users', BOB))));
await check('blocks listing the users collection', assertFails(getDocs(collection(alice, 'users'))));

console.log('L3 — org creation blocked for clients');
await check('blocks client org creation (incl. billing fields)',
  assertFails(setDoc(doc(alice, 'organizations', 'org_x'),
    { id: 'org_x', slug: 'acme', tier: 'enterprise', subscriptionStatus: 'active', domainVerified: true })));

await testEnv.cleanup();

if (failures > 0) {
  console.error(`\n${failures} rules assertion(s) failed`);
  process.exit(1);
}
console.log('\nAll firestore.rules assertions passed');
