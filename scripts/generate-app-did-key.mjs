#!/usr/bin/env node
/**
 * Mint the signing keypair for the app DID (`did:web:did.voxpop.audio`).
 *
 * ## What this is for
 *
 * The DID document has always been a *pointer* — an `#atproto_space_host`
 * service endpoint naming Antiphony as custodian, and nothing else.
 * `specs/admin-dashboard.md` puts it bluntly: "a pointer, not an identity you
 * can hold." A `verificationMethod` is what turns it into an identity you can
 * hold: a public key anyone can resolve, whose private half only this service
 * has.
 *
 * That unlocks two things, in this order:
 *
 *  1. **Signed service auth to Antiphony.** Replaces the shared
 *     `ANTIPHONY_SERVICE_TOKEN` secret with a short-lived JWT signed by this
 *     key (`lib/antiphony-service-auth.ts`). Antiphony holds only the public
 *     half — which it *already* snapshots at deploy time via `validate-pins.ts`,
 *     so verification needs no request-path network I/O.
 *  2. **Repo-level attestation**, later. The "unsigned-repo gap" deferred in
 *     `atproto-authority-model.md` (bbthorson/antiphony) is closed by signing
 *     commits with this same key. Nothing here commits us to that.
 *
 * ## Why P-256 (ES256) and not Ed25519
 *
 * `lib/auth/session-jwt.ts` uses Ed25519, and that remains right for the session
 * JWT — it is our own credential, verified by our own services. This key is
 * different: it goes in an **AT Protocol** DID document, whose crypto suite
 * admits only secp256k1 (K-256) and NIST P-256. Ed25519 is not an option.
 *
 * Between the two permitted curves, P-256 wins on where the *verifier* runs:
 * Antiphony's core-api is a Cloudflare Worker, and Workers' WebCrypto implements
 * ES256 natively while secp256k1 requires a userland library. (The `voxpop.audio`
 * organizational account uses secp256k1 — `zQ3s…` — because bsky.network minted
 * it, not because we chose it.)
 *
 * ## Usage
 *
 *   node scripts/generate-app-did-key.mjs            # print, change nothing
 *   node scripts/generate-app-did-key.mjs --write    # also patch did.json
 *
 * The private JWK is printed **once** and never written to disk. It belongs in
 * the BFF *Worker's* secret store — not Secret Manager; the BFF has been a
 * Cloudflare Worker since Phase D (`apps/vox-pop-api/wrangler.jsonc`). Prefer
 * the piped form, which never displays it at all:
 *
 *   node scripts/generate-app-did-key.mjs --write --secret-only \
 *       | npx wrangler secret put APP_DID_SIGNING_KEY --name vox-pop-api
 *
 * If you lose it, re-run this and publish the new public half (see "Rotation"
 * below).
 *
 * ## Rotation
 *
 * Antiphony snapshots the resolved DID document and treats any change as an
 * explicit re-keying event that must be acknowledged, never silently absorbed
 * (`atproto-authority-model.md`, the pinning-layer contract). So rotation is:
 * publish the new `verificationMethod` alongside the old, acknowledge the drift
 * on Antiphony's side, flip the signer, then drop the old entry. The document
 * carries both keys for the length of that window — which is why
 * `verificationMethod` is an array and the signer selects by `kid`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const APP_DID = 'did:web:did.voxpop.audio';

/** The fragment AT Protocol conventionally gives a repo's signing key. */
const KEY_FRAGMENT = '#atproto';

const DID_JSON = join(
    dirname(dirname(fileURLToPath(import.meta.url))),
    'infra/did-web/public/.well-known/did.json',
);

/**
 * multicodec `p256-pub` (0x1200), unsigned-varint encoded. Two bytes, constant —
 * spelled out rather than pulled from `multiformats` so this script stays
 * dependency-free apart from `jose`, which the BFF already ships.
 */
const P256_MULTICODEC_PREFIX = Uint8Array.from([0x80, 0x24]);

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** base58btc, i.e. multibase `z`. Big-endian byte string -> alphabet digits. */
function base58btc(bytes) {
    // Leading zero bytes are not representable positionally, so they are
    // carried across as literal '1's — the standard base58 convention.
    let leadingZeros = 0;
    while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros++;

    const digits = [0];
    for (const byte of bytes.subarray(leadingZeros)) {
        let carry = byte;
        for (let i = 0; i < digits.length; i++) {
            carry += digits[i] << 8;
            digits[i] = carry % 58;
            carry = (carry / 58) | 0;
        }
        while (carry > 0) {
            digits.push(carry % 58);
            carry = (carry / 58) | 0;
        }
    }

    return (
        '1'.repeat(leadingZeros) +
        digits
            .reverse()
            .map((d) => BASE58_ALPHABET[d])
            .join('')
    );
}

/**
 * JWK (uncompressed x/y) -> SEC1 *compressed* point, the form multikey encodes.
 * The leading byte records the parity of y, which is enough to recover it from
 * x on the curve — so the 65-byte uncompressed point becomes 33 bytes.
 */
function compressedPoint(jwk) {
    const x = Buffer.from(jwk.x, 'base64url');
    const y = Buffer.from(jwk.y, 'base64url');
    if (x.length !== 32 || y.length !== 32) {
        throw new Error(`expected 32-byte P-256 coordinates, got x=${x.length} y=${y.length}`);
    }
    const parity = (y[y.length - 1] & 1) === 0 ? 0x02 : 0x03;
    return Buffer.concat([Buffer.from([parity]), x]);
}

/**
 * WebCrypto rather than `jose`, even though the BFF ships jose. This script sits
 * at the repo root, and npm hoisted no copy of jose there — it resolves only
 * inside the workspaces that declare it — so `import 'jose'` here died with
 * ERR_MODULE_NOT_FOUND, which is to say the exact command the README and the
 * deploy workflow's error message tell you to run did not work. Node's own
 * P-256 does everything this needs, and keeps the script runnable with nothing
 * installed at all, which is the right property for a key-minting tool.
 *
 * `exportKey('jwk')` adds `ext` and `key_ops`; strip them, so what gets stored
 * is the key and not trivia about the API that happened to mint it.
 */
const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
);

const bareJwk = ({ kty, crv, x, y, d }) =>
    d === undefined ? { kty, crv, x, y } : { kty, crv, x, y, d };

const publicJwk = bareJwk(await crypto.subtle.exportKey('jwk', publicKey));
const privateJwk = bareJwk(await crypto.subtle.exportKey('jwk', privateKey));

const publicKeyMultibase =
    'z' + base58btc(Buffer.concat([P256_MULTICODEC_PREFIX, compressedPoint(publicJwk)]));

const verificationMethod = {
    id: `${APP_DID}${KEY_FRAGMENT}`,
    type: 'Multikey',
    controller: APP_DID,
    publicKeyMultibase,
};

/**
 * `--secret-only` puts the private JWK **alone** on stdout and every human-
 * readable line on stderr, so the key can be piped straight into the secret
 * store without ever being rendered:
 *
 *   node scripts/generate-app-did-key.mjs --write --secret-only \
 *       | npx wrangler secret put APP_DID_SIGNING_KEY --name vox-pop-api
 *
 * This is not tidiness. Anything that renders this terminal — a screen share, a
 * scrollback buffer, an agent reading command output, a CI log — holds the
 * production signing key from the moment it is printed, and the only remedy is
 * a rotation, which is a two-repo dance (see "Rotation" above). Piped, the key
 * exists in a pipe and in Cloudflare and nowhere else.
 *
 * The cost of the pipe is that a failure downstream loses the key silently:
 * nothing printed it, so there is nothing to recover. That is recoverable —
 * re-run, since `--write` REPLACES the entry with the same id rather than
 * appending a second one — but check `wrangler whoami` first and save yourself
 * the round trip.
 */
const secretOnly = process.argv.includes('--secret-only');

/** Human output. Goes to stderr under --secret-only so stdout stays the key. */
const say = secretOnly ? (...args) => console.error(...args) : (...args) => console.log(...args);

say('\n=== PUBLIC — goes in did.json (safe to commit) ===\n');
say(JSON.stringify(verificationMethod, null, 2));

const privateJwkLine = JSON.stringify({ ...privateJwk, kid: KEY_FRAGMENT, alg: 'ES256' });

if (secretOnly) {
    say('\n=== PRIVATE — on stdout only, for the pipe. Nothing displays it. ===');
    say('If the downstream command failed, re-run: this key is unrecoverable.\n');
} else {
    say('\n=== PRIVATE — printed once, never written to disk ===');
    say('Store as the `APP_DID_SIGNING_KEY` secret. See lib/antiphony-service-auth.ts.\n');
}

// The one write to stdout that must survive --secret-only.
console.log(privateJwkLine);

if (process.argv.includes('--write')) {
    const doc = JSON.parse(readFileSync(DID_JSON, 'utf8'));

    // The multikey context is what makes `type: "Multikey"` resolvable; the
    // base DID context alone does not define it.
    const MULTIKEY_CONTEXT = 'https://w3id.org/security/multikey/v1';
    if (!doc['@context'].includes(MULTIKEY_CONTEXT)) doc['@context'].push(MULTIKEY_CONTEXT);

    // Append rather than replace: during a rotation window both keys are
    // published, and the signer picks by `kid`.
    const existing = (doc.verificationMethod ?? []).filter((vm) => vm.id !== verificationMethod.id);
    doc.verificationMethod = [...existing, verificationMethod];

    // `service` is load-bearing and untouched: Antiphony's deploy gate
    // (`validate-pins.ts`) requires the `#atproto_space_host` endpoint host to
    // match `ANTIPHONY_PDS_HOST` (the var name predates the entry it now
    // gates), and it is the exit-sovereignty mechanism that justified `did:web`
    // in the first place. Never drop it.
    writeFileSync(DID_JSON, JSON.stringify(doc, null, 2) + '\n');
    // `say`, not console.log: under --secret-only, stdout is the secret, and a
    // trailing "Wrote …" line would be stored as part of the key.
    say(`\nWrote ${DID_JSON}`);
    say('This is a re-keying event — acknowledge the drift on Antiphony before deploying.');
}
