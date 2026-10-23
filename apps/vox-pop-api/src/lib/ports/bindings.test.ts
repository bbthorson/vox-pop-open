import { describe, it, expect, vi } from 'vitest';

/**
 * The binding surface.
 *
 * ## What this file used to test, and why it no longer can
 *
 * It tested the Phase C switch: every binding was a `pick(postgres, firebase)`
 * reading `DATABASE_URL` **per call**, and these tests asserted that cutover and
 * rollback were a `gcloud run services update` rather than a redeploy. The
 * switch is gone — both sides of every `pick()` were statically imported, so
 * `firebase-admin` was in the bundle whether or not a call reached it, and
 * `firebase-admin` does not run on workerd.
 *
 * What is left worth asserting is smaller but not nothing: that the re-export
 * surface callers import actually reaches the adapter it claims to. These are
 * one-line delegations, and a one-line delegation to the wrong module is
 * precisely the mistake that reads correctly in review — which is the shape of
 * the Wave 1 split-brain that shipped in `reply-notifications.ts`.
 */

const pushTokens = {
    registerPushDevice: vi.fn(async () => {}),
    disablePushDevice: vi.fn(async () => {}),
    isPushDeviceRegistered: vi.fn(async () => true),
    listPushDevices: vi.fn(async () => [{ kind: 'expo' as const, token: 'ExponentPushToken[tok]' }]),
};

vi.mock('../../adapters/outbound/postgres/push-token-store.js', () => pushTokens);

const device = (token: string) => ({ kind: 'expo' as const, token: `ExponentPushToken[${token}]` });

const { registerPushDevice, disablePushDevice, listPushDevices } = await import('./bindings.js');

describe('delegation', () => {
    it('routes writes to the Postgres adapter', async () => {
        await registerPushDevice('u-1', device('tok'));
        expect(pushTokens.registerPushDevice).toHaveBeenCalledWith('u-1', device('tok'));
    });

    it('routes reads to the Postgres adapter', async () => {
        expect(await listPushDevices('u-1')).toEqual([device('tok')]);
        expect(pushTokens.listPushDevices).toHaveBeenCalledWith('u-1');
    });

    it('passes every argument through rather than reconstructing the call', async () => {
        await disablePushDevice('u-2', 'expo', 'stale-tok');
        expect(pushTokens.disablePushDevice).toHaveBeenCalledWith('u-2', 'expo', 'stale-tok');
    });
});

describe('no store switch', () => {
    it('does not export selectedStore or logSelectedStore', async () => {
        const bindings = await import('./bindings.js');

        // Both were the switch's public surface, and `logSelectedStore()` was
        // called from `index.ts` on every boot. Their absence is asserted rather
        // than assumed because re-adding either would mean the Firebase half had
        // come back — which is what puts `firebase-admin` in the Worker bundle.
        expect('selectedStore' in bindings).toBe(false);
        expect('logSelectedStore' in bindings).toBe(false);
    });

    it('reaches the same adapter regardless of DATABASE_URL', async () => {
        // The old behaviour was that changing this mid-process changed the
        // destination. There is only one destination now.
        vi.stubEnv('DATABASE_URL', undefined);
        await registerPushDevice('u-1', device('before'));

        vi.stubEnv('DATABASE_URL', 'postgresql://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb');
        await registerPushDevice('u-1', device('after'));

        expect(pushTokens.registerPushDevice).toHaveBeenCalledTimes(2);
        vi.stubEnv('DATABASE_URL', undefined);
    });
});
