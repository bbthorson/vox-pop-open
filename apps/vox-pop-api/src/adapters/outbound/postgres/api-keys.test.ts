import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `api_keys` — personal API keys. What matters is the security shape: only a
 * digest is stored, a revoked key redeems as nothing, one user cannot revoke
 * another's key, and the live-key cap holds.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

process.env.LOG_LEVEL = 'silent';

const { createApiKey, listApiKeys, revokeApiKey, redeemApiKey, isApiKey, MAX_ACTIVE_API_KEYS } = await import(
    './api-keys.js'
);

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function created(uid: string, name = 'script') {
    const result = await createApiKey(uid, name);
    if (!result.ok) throw new Error('expected a key');
    return result;
}

describe('api-keys', () => {
    it('stores a digest, never the key, and redeems to the owner', async () => {
        const { key, summary } = await created('u-1', 'laptop');
        expect(isApiKey(key)).toBe(true);
        expect(summary).toMatchObject({ name: 'laptop', hint: key.slice(-4), lastUsedAt: null, revokedAt: null });

        const { rows } = await harness.db.query<{ key_hash: string }>('SELECT key_hash FROM api_keys');
        expect(rows[0]?.key_hash).not.toContain(key);
        expect(rows[0]?.key_hash).toMatch(/^[0-9a-f]{64}$/);

        await expect(redeemApiKey(key)).resolves.toEqual({ uid: 'u-1', keyId: summary.id });
        const [listed] = await listApiKeys('u-1');
        expect(listed?.lastUsedAt).toBeInstanceOf(Date);
    });

    it('redeems nothing for an unknown, malformed or revoked key', async () => {
        const { key, summary } = await created('u-1');
        await expect(redeemApiKey('vpk_not-a-real-key')).resolves.toBeNull();
        await expect(redeemApiKey('vpr_wrong-class')).resolves.toBeNull();

        await expect(revokeApiKey('u-1', summary.id)).resolves.toBe(true);
        await expect(redeemApiKey(key)).resolves.toBeNull();
        // Revoked keys stay listed, marked as such.
        const [listed] = await listApiKeys('u-1');
        expect(listed?.revokedAt).toBeInstanceOf(Date);
    });

    it("cannot revoke someone else's key", async () => {
        const { key, summary } = await created('u-1');
        await expect(revokeApiKey('u-2', summary.id)).resolves.toBe(false);
        await expect(redeemApiKey(key)).resolves.not.toBeNull();
        await expect(listApiKeys('u-2')).resolves.toEqual([]);
    });

    it('caps live keys per user, and a revoke frees a slot', async () => {
        const keys = [];
        for (let i = 0; i < MAX_ACTIVE_API_KEYS; i++) keys.push(await created('u-1', `k${i}`));
        await expect(createApiKey('u-1', 'one too many')).resolves.toEqual({ ok: false, reason: 'limit_reached' });
        // Another user is unaffected.
        await expect(createApiKey('u-2', 'mine')).resolves.toMatchObject({ ok: true });

        await revokeApiKey('u-1', keys[0]!.summary.id);
        await expect(createApiKey('u-1', 'replacement')).resolves.toMatchObject({ ok: true });
    });
});
