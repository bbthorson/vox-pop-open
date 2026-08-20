import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Which `StagedAudioStore` `lib/ports/bindings.ts` selects, and — the part worth
 * a test of its own — that it refuses to select the in-memory one in
 * production.
 *
 * This is the only binding in that file whose fallback is not another durable
 * store, so it is the only one where "unconfigured" is a deploy that must not
 * come up. The check runs at import, which is exactly why it needs asserting
 * here: nothing else in the suite would notice it being softened to a warning,
 * and the symptom in production is a visitor being told their recording expired.
 *
 * `vi.resetModules()` between cases because the selection happens once, at
 * module evaluation.
 */

const R2_ENV = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;

function configureR2() {
    process.env.R2_ACCOUNT_ID = 'acct';
    process.env.R2_ACCESS_KEY_ID = 'ak';
    process.env.R2_SECRET_ACCESS_KEY = 'sk';
}

function unconfigureR2() {
    for (const k of R2_ENV) delete process.env[k];
}

const originalNodeEnv = process.env.NODE_ENV;

beforeEach(() => {
    vi.resetModules();
    process.env.LOG_LEVEL = 'silent';
});

afterEach(() => {
    unconfigureR2();
    process.env.NODE_ENV = originalNodeEnv;
});

describe('staged-audio store selection', () => {
    it('refuses to boot in production when R2 is unconfigured', async () => {
        unconfigureR2();
        process.env.NODE_ENV = 'production';

        // Importing the bindings IS the boot. A service that came up here would
        // serve happily and lose one recording per isolate recycle, reported to
        // the visitor as an expiry, with nothing in the logs naming the cause.
        await expect(import('./bindings.js')).rejects.toThrow(
            /R2 is not configured and NODE_ENV=production/,
        );
    });

    it('names the three variables to set', async () => {
        unconfigureR2();
        process.env.NODE_ENV = 'production';

        await expect(import('./bindings.js')).rejects.toThrow(
            /R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY/,
        );
    });

    it('falls back to the in-memory store outside production', async () => {
        unconfigureR2();
        process.env.NODE_ENV = 'development';

        const { stagedAudioStore } = await import('./bindings.js');

        // Round-trips through the map rather than reaching the network.
        await stagedAudioStore.save('pending/x.webm', new Uint8Array([1, 2, 3]), 'audio/webm');
        expect(Array.from(await stagedAudioStore.read('pending/x.webm'))).toEqual([1, 2, 3]);

        await stagedAudioStore.delete('pending/x.webm');
        await expect(stagedAudioStore.read('pending/x.webm')).rejects.toThrow(/not found/);
    });

    it('selects R2 whenever the credentials are present, production or not', async () => {
        configureR2();
        process.env.NODE_ENV = 'development';

        const { stagedAudioStore } = await import('./bindings.js');
        const { r2StagedAudioStore } = await import('../../adapters/outbound/r2/staged-audio-store.js');

        // Identity, not behaviour: a dev with real credentials should be
        // exercising the real adapter, not a lookalike.
        expect(stagedAudioStore).toBe(r2StagedAudioStore);
    });
});
