#!/usr/bin/env node
/**
 * Confirm the running BFF holds the private half of the key published in the
 * app DID document — i.e. that `APP_DID_SIGNING_KEY` and `did.json` are two
 * halves of ONE keypair.
 *
 * ## Why this needs a tool at all
 *
 * Every other misconfiguration here announces itself. This one does not:
 *
 *  - A Worker secret cannot be read back, so the stored value is unobservable.
 *  - `generate-app-did-key.mjs` mints a FRESH keypair on every run, so running
 *    it twice — once for `--write`, once to get something to paste — produces
 *    two halves that do not go together.
 *  - `lib/antiphony-service-auth.ts` swallows every signing error and falls
 *    back to `ANTIPHONY_SERVICE_TOKEN`, by design, so calls keep succeeding.
 *
 * A mismatched pair therefore looks exactly like a correct one, until Antiphony
 * ships verification and starts rejecting tokens signed by a key its snapshot
 * does not contain. This compares the public point the service derives from its
 * secret (`/health`) against the point published in the document.
 *
 * ## Usage
 *
 *   node scripts/check-app-did-key.mjs                      # production
 *   node scripts/check-app-did-key.mjs --health http://localhost:8091/health
 *   node scripts/check-app-did-key.mjs --doc infra/did-web/public/.well-known/did.json
 *
 * `--doc` reads the document from disk instead of resolving it, which is how
 * you check a deploy BEFORE the Pages upload has propagated.
 */

import { readFileSync } from 'node:fs';

const arg = (flag, fallback) => {
    const i = process.argv.indexOf(flag);
    return i === -1 ? fallback : process.argv[i + 1];
};

const DID_URL = arg('--did', 'https://did.voxpop.audio/.well-known/did.json');
const HEALTH_URL = arg('--health', 'https://api.voxpop.audio/health');
const DOC_PATH = arg('--doc', null);

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** multibase `z` -> bytes. The inverse of the encoder in generate-app-did-key.mjs. */
function decodeMultibase(mb) {
    if (mb[0] !== 'z') throw new Error(`expected multibase 'z' (base58btc), got '${mb[0]}'`);
    let bytes = [0];
    for (const ch of mb.slice(1)) {
        let carry = BASE58.indexOf(ch);
        if (carry < 0) throw new Error(`invalid base58 character '${ch}'`);
        for (let i = 0; i < bytes.length; i++) {
            carry += bytes[i] * 58;
            bytes[i] = carry & 0xff;
            carry >>= 8;
        }
        while (carry > 0) {
            bytes.push(carry & 0xff);
            carry >>= 8;
        }
    }
    for (const ch of mb.slice(1)) {
        if (ch !== '1') break;
        bytes.push(0);
    }
    return Buffer.from(bytes.reverse());
}

const fail = (msg) => {
    console.error(`FAIL  ${msg}`);
    process.exitCode = 1;
};

const doc = DOC_PATH
    ? JSON.parse(readFileSync(DOC_PATH, 'utf8'))
    : await (await fetch(DID_URL)).json();
console.log(`document: ${DOC_PATH ?? DID_URL}`);

const health = await (await fetch(HEALTH_URL)).json();
console.log(`service:  ${HEALTH_URL}  (sha ${health.sha ?? '?'})\n`);

const key = health.appDidKey;
if (!key) {
    fail('/health has no `appDidKey` — the service predates this check. Deploy it first.');
    process.exit(1);
}
if (!key.configured) {
    fail('the service has no APP_DID_SIGNING_KEY set — it is signing nothing.');
    process.exit(1);
}
if (!key.valid) {
    fail(`the service rejected its own secret: ${key.error}`);
    process.exit(1);
}

const vm = (doc.verificationMethod ?? []).find((m) => m.id.endsWith(key.kid));
if (!vm) {
    const ids = (doc.verificationMethod ?? []).map((m) => m.id).join(', ') || '(none)';
    fail(`no verificationMethod matches the service's kid '${key.kid}'. Document has: ${ids}`);
    process.exit(1);
}
console.log(`kid '${key.kid}' resolves to ${vm.id}`);

const decoded = decodeMultibase(vm.publicKeyMultibase);
if (decoded[0] !== 0x80 || decoded[1] !== 0x24) {
    fail(`multicodec prefix is 0x${decoded[0].toString(16)} 0x${decoded[1].toString(16)}, not p256-pub (0x80 0x24)`);
}
const point = decoded.subarray(2);
if (point.length !== 33) fail(`compressed point is ${point.length} bytes, want 33`);

// x is the point minus its parity byte; y is recovered from the parity bit.
const publishedX = point.subarray(1).toString('base64url');
const servedX = key.publicJwk?.x;
const servedYParity = (Buffer.from(key.publicJwk?.y ?? '', 'base64url').at(-1) & 1) === 0 ? 0x02 : 0x03;

if (publishedX !== servedX) {
    fail('the service is signing with a DIFFERENT keypair than the document publishes.');
    console.error('      This is the two-runs-of-the-keygen mistake. Re-mint and re-provision');
    console.error('      both halves together (infra/did-web/README.md).');
    process.exit(1);
}
if (servedYParity !== point[0]) {
    fail(`y parity disagrees: document says 0x0${point[0]}, service key says 0x0${servedYParity}`);
    process.exit(1);
}

console.log('\nPASS  the deployed service holds the private half of the published key.');
