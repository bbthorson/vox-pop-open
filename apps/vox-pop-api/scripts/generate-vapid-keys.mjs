/**
 * Generate a VAPID key pair for Web Push.
 *
 *     node scripts/generate-vapid-keys.mjs
 *
 * Prints the pair in the unpadded base64url form the sender
 * (`src/adapters/outbound/push/web-push.ts`) and the browser both expect — the
 * same shape `npx web-push generate-vapid-keys` prints. Nothing is written to
 * disk; copy the values where they go:
 *
 *   VAPID_PUBLIC_KEY       wrangler.jsonc vars (public) — apps/vox-pop-api
 *   VAPID_PRIVATE_KEY      secret: npx wrangler secret put VAPID_PRIVATE_KEY --name vox-pop-api
 *   VAPID_SUBJECT          wrangler.jsonc vars: `mailto:you@example.com` or an https URL
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY   apps/web env (the SAME public key; the browser
 *                                  subscribes with it)
 *
 * Rotating the pair invalidates every existing browser subscription: each
 * browser must turn notifications off and on again.
 */
import { generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = privateKey.export({ format: 'jwk' });

const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
]).toString('base64url');

console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
