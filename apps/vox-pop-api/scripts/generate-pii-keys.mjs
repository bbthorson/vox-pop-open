/**
 * Generate the two PII secrets `src/lib/pii-crypto.ts` reads.
 *
 *   node apps/vox-pop-api/scripts/generate-pii-keys.mjs
 *
 * Prints values for `wrangler secret put`. Nothing is written to disk. Keep a
 * copy somewhere other than Cloudflare: losing them loses every stored phone
 * number and email address.
 */
import { randomBytes } from 'node:crypto';

const keyId = `k${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
console.log(`PII_ENCRYPTION_KEYS=${keyId}:${randomBytes(32).toString('base64')}`);
console.log(`PII_BLIND_INDEX_KEY=${randomBytes(32).toString('base64')}`);
console.log('');
console.log('Set both with `npx wrangler secret put <NAME>` in apps/vox-pop-api.');
console.log('To rotate the encryption key later, prepend a new id:key to PII_ENCRYPTION_KEYS;');
console.log('the blind index key cannot rotate without recomputing every hash.');
