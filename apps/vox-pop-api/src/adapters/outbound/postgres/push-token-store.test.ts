import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `push_tokens` against a real Postgres — see `testing/harness.ts` for why these
 * are not mocked-SQL tests.
 *
 * What is worth testing here is not "does an INSERT insert". It is the contract
 * the callers depend on: **registering twice is a no-op, and removing something
 * absent is not an error** (both are fire-and-forget with no error path), that
 * everything is scoped by uid and kind, and that a web subscription's keys are
 * stored with it and replaced when the browser rotates them.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    registerPushDevice,
    disablePushDevice,
    deleteAllPushDevices,
    isPushDeviceRegistered,
    listPushDevices,
    MAX_PUSH_DEVICES_PER_USER,
} = await import('./push-token-store.js');

beforeEach(async () => {
    await harness.reset();
    // `0005_wave4_foreign_keys.sql` / `0013_push_devices.sql` make "the uid owning
    // this row has a profile" a database fact.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

const expo = (token: string) => ({ kind: 'expo' as const, token: `ExponentPushToken[${token}]` });
const web = (endpoint: string, auth = 'auth-1') => ({
    kind: 'web' as const,
    token: `https://fcm.googleapis.com/fcm/send/${endpoint}`,
    keys: { p256dh: 'p256dh-1', auth },
});

describe('registerPushDevice', () => {
    it('registers an expo device and a web device side by side', async () => {
        await registerPushDevice('u-1', expo('a'));
        await registerPushDevice('u-1', web('w'));
        expect(await listPushDevices('u-1')).toEqual([expo('a'), web('w')]);
    });

    it('is idempotent — registering the same device twice leaves one row', async () => {
        await registerPushDevice('u-1', expo('a'));
        await registerPushDevice('u-1', expo('a'));
        expect(await listPushDevices('u-1')).toEqual([expo('a')]);
    });

    it('replaces the keys when a web subscription is re-registered under the same endpoint', async () => {
        await registerPushDevice('u-1', web('w', 'old-auth'));
        await registerPushDevice('u-1', web('w', 'new-auth'));
        expect(await listPushDevices('u-1')).toEqual([web('w', 'new-auth')]);
    });

    it('lets two users hold the same token (the key is (uid, kind, token), not the token)', async () => {
        await registerPushDevice('u-1', expo('shared'));
        await registerPushDevice('u-2', expo('shared'));
        expect(await listPushDevices('u-1')).toEqual([expo('shared')]);
        expect(await listPushDevices('u-2')).toEqual([expo('shared')]);
    });

    it('keeps a web endpoint and an expo token with the same string apart', async () => {
        const token = 'ExponentPushToken[x]';
        await registerPushDevice('u-1', { kind: 'expo', token });
        await disablePushDevice('u-1', 'web', token);
        expect(await listPushDevices('u-1')).toEqual([{ kind: 'expo', token }]);
    });
});

describe('the per-user device cap', () => {
    /** Insert with an explicit age so "oldest" does not depend on clock resolution. */
    const seedExpo = (uid: string, name: string, minutesAgo: number) =>
        harness.db.query(
            `INSERT INTO push_tokens (uid, kind, token, created_at)
             VALUES ($1, 'expo', $2, now() - make_interval(mins => $3))`,
            [uid, expo(name).token, minutesAgo],
        );

    it('evicts the oldest device when a registration goes over the cap', async () => {
        for (let i = 0; i < MAX_PUSH_DEVICES_PER_USER; i++) await seedExpo('u-1', `d${i}`, i + 1);

        await registerPushDevice('u-1', expo('newest'));

        const devices = await listPushDevices('u-1');
        expect(devices).toHaveLength(MAX_PUSH_DEVICES_PER_USER);
        expect(devices).toContainEqual(expo('newest'));
        // `d19` was seeded as the oldest.
        expect(devices).not.toContainEqual(expo(`d${MAX_PUSH_DEVICES_PER_USER - 1}`));
        expect(devices).toContainEqual(expo('d0'));
    });

    it('evicts nothing at or under the cap, and nothing of another user', async () => {
        for (let i = 0; i < MAX_PUSH_DEVICES_PER_USER - 1; i++) await seedExpo('u-1', `d${i}`, i + 1);
        for (let i = 0; i < MAX_PUSH_DEVICES_PER_USER; i++) await seedExpo('u-2', `d${i}`, i + 1);

        await registerPushDevice('u-1', expo('newest'));

        expect(await listPushDevices('u-1')).toHaveLength(MAX_PUSH_DEVICES_PER_USER);
        expect(await listPushDevices('u-2')).toHaveLength(MAX_PUSH_DEVICES_PER_USER);
    });
});

describe('disablePushDevice', () => {
    it('removes only that device', async () => {
        await registerPushDevice('u-1', expo('a'));
        await registerPushDevice('u-1', expo('b'));
        await disablePushDevice('u-1', 'expo', expo('a').token);
        expect(await listPushDevices('u-1')).toEqual([expo('b')]);
    });

    it('does not throw for a device that was never registered', async () => {
        await expect(disablePushDevice('u-1', 'expo', 'never-seen')).resolves.toBeUndefined();
    });

    it("does not reach into another user's rows", async () => {
        await registerPushDevice('u-1', expo('shared'));
        await registerPushDevice('u-2', expo('shared'));
        await disablePushDevice('u-1', 'expo', expo('shared').token);
        expect(await listPushDevices('u-2')).toEqual([expo('shared')]);
    });
});

describe('isPushDeviceRegistered', () => {
    it('is false for an unknown device, true once registered, false once disabled', async () => {
        expect(await isPushDeviceRegistered('u-1', 'expo', expo('a').token)).toBe(false);
        await registerPushDevice('u-1', expo('a'));
        expect(await isPushDeviceRegistered('u-1', 'expo', expo('a').token)).toBe(true);
        await disablePushDevice('u-1', 'expo', expo('a').token);
        expect(await isPushDeviceRegistered('u-1', 'expo', expo('a').token)).toBe(false);
    });

    // The uid predicate stops this answering "yes, somebody has that token",
    // which drives the browser notification toggle and would be both wrong and a
    // small information leak.
    it('is scoped to the user, not to the token alone', async () => {
        await registerPushDevice('u-2', expo('shared'));
        expect(await isPushDeviceRegistered('u-1', 'expo', expo('shared').token)).toBe(false);
    });
});

describe('listPushDevices', () => {
    it('returns an empty array for a user with no devices', async () => {
        expect(await listPushDevices('nobody')).toEqual([]);
    });

    // Rows written before web endpoints were limited to known push services.
    it('drops a web row whose endpoint is not on a known push service, keeping the rest', async () => {
        await registerPushDevice('u-1', expo('phone'));
        await harness.db.query(
            `INSERT INTO push_tokens (uid, kind, token, keys)
             VALUES ('u-1', 'web', 'https://attacker.example/hook', '{"p256dh":"p","auth":"a"}'::jsonb)`,
        );
        expect(await listPushDevices('u-1')).toEqual([expo('phone')]);
    });

    it('returns a stable order across calls', async () => {
        for (const t of ['t3', 't1', 't2']) await registerPushDevice('u-1', expo(t));
        expect(await listPushDevices('u-1')).toEqual(await listPushDevices('u-1'));
    });
});

describe('deleteAllPushDevices', () => {
    it('drops every device for the uid and none of anyone else', async () => {
        await registerPushDevice('u-1', expo('phone'));
        await registerPushDevice('u-1', web('laptop'));
        await registerPushDevice('u-2', expo('theirs'));

        await deleteAllPushDevices('u-1');

        expect(await listPushDevices('u-1')).toEqual([]);
        expect(await listPushDevices('u-2')).toEqual([expo('theirs')]);
    });
});

describe('the table constraints', () => {
    it('refuses a web row without keys, and an expo row with them', async () => {
        await expect(
            harness.db.query(`INSERT INTO push_tokens (uid, kind, token) VALUES ('u-1', 'web', 'https://x')`),
        ).rejects.toThrow();
        await expect(
            harness.db.query(`INSERT INTO push_tokens (uid, kind, token, keys) VALUES ('u-1', 'expo', 't', '{}'::jsonb)`),
        ).rejects.toThrow();
    });
});
